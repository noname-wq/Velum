/**
 * Procedural cosmetic filters: selectors CSS cannot express, such as
 * `.post:has-text(Sponsored):upward(2)` or `.ad:remove()`.
 *
 * The same parser runs in the list compiler (to keep only filters this engine
 * understands) and in the content script `entrypoints/procedural.ts`, which is
 * injected only into pages that have site-specific procedural filters.
 *
 * Supported (uBlock Origin / AdGuard names):
 *   :has-text()  :-abp-contains()  :contains()      text or /regex/ match
 *   :upward()    :nth-ancestor()                    n-th ancestor or closest(selector)
 *   :matches-css() / -before() / -after()           computed style match
 *   :min-text-length()  :xpath()
 *   :has() / :-abp-has() / :if()  and  :not() / :if-not()  with procedural arguments
 * Actions (last): :remove()  :style(decl)  :remove-attr(name)  :remove-class(name)
 */

export type Task =
  | { op: 'query'; css: string }
  | { op: 'match'; css: string }
  | { op: 'has-text'; text: string }
  | { op: 'upward'; n: number; css: string }
  | { op: 'matches-css'; pseudo: string | null; prop: string; value: string }
  | { op: 'min-text-length'; n: number }
  | { op: 'xpath'; expr: string }
  | { op: 'has'; inner: ProceduralSelector[] }
  | { op: 'not'; inner: ProceduralSelector[] };

export type Action =
  | { type: 'hide' }
  | { type: 'remove' }
  | { type: 'style'; decls: [string, string][] }
  | { type: 'remove-attr'; names: string }
  | { type: 'remove-class'; names: string };

export interface ProceduralSelector {
  tasks: Task[];
  action: Action;
}

const OPS: Record<string, string> = {
  'has-text': 'has-text',
  '-abp-contains': 'has-text',
  contains: 'has-text',
  upward: 'upward',
  'nth-ancestor': 'upward',
  'matches-css': 'matches-css',
  'matches-css-before': 'matches-css',
  'matches-css-after': 'matches-css',
  'min-text-length': 'min-text-length',
  xpath: 'xpath',
  '-abp-has': 'has',
  if: 'has',
  'if-not': 'not',
};
const MAYBE_PROCEDURAL: Record<string, 'has' | 'not'> = { has: 'has', not: 'not' };
const ACTIONS = new Set(['remove', 'style', 'remove-attr', 'remove-class']);

interface Pseudo {
  name: string;
  arg: string;
  start: number;
  end: number;
}

/** Reads a balanced `( … )` argument starting at `open`; returns the index after `)`. */
function readArg(s: string, open: number): number {
  let depth = 0;
  let quote = '';
  for (let i = open; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '\\') {
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return i + 1;
  }
  return -1;
}

/** Top-level `:name(arg)` occurrences (outside quotes, brackets and other parens). */
function topLevelPseudos(s: string): Pseudo[] | null {
  const out: Pseudo[] = [];
  let quote = '';
  let bracket = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '\\') {
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[') bracket++;
    else if (ch === ']') bracket--;
    else if (ch === '(' && !bracket) {
      const end = readArg(s, i);
      if (end < 0) return null;
      i = end - 1;
    } else if (ch === ':' && !bracket) {
      const m = /^:(-?[a-z][a-z-]*)\(/i.exec(s.slice(i));
      if (!m) continue;
      const open = i + m[0].length - 1;
      const end = readArg(s, open);
      if (end < 0) return null;
      out.push({ name: m[1]!.toLowerCase(), arg: s.slice(open + 1, end - 1), start: i, end });
      i = end - 1;
    }
  }
  return out;
}

/** Splits on top-level commas. */
export function splitSelectorList(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '\\') {
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (ch === ',' && depth === 0) {
      out.push(s.slice(from, i).trim());
      from = i + 1;
    }
  }
  out.push(s.slice(from).trim());
  return out;
}

const unquote = (s: string) => {
  const t = s.trim();
  return /^(["']).*\1$/.test(t) ? t.slice(1, -1) : t;
};

/** Native CSS between procedural steps → `query` (combinator first) or `match` (+ `query`). */
function nativeTasks(css: string, first: boolean): Task[] | null {
  const text = css.trim();
  if (!text) return [];
  if (first) return [{ op: 'query', css: /^[>+~]/.test(text) ? `:scope ${text}` : text }];
  if (/^[>+~]/.test(text) || /^\s/.test(css)) return [{ op: 'query', css: `:scope ${text}` }];
  // A compound continuing the previous element (`:has-text(x).y > .z`).
  const m = /^((?:[^\s>+~[(\\]|\\.|\[[^\]]*\]|\((?:[^()]|\([^()]*\))*\))+)(.*)$/s.exec(text);
  if (!m) return null;
  const rest = m[2]!;
  const tasks: Task[] = [{ op: 'match', css: m[1]! }];
  if (rest.trim()) tasks.push({ op: 'query', css: `:scope ${rest.trim()}` });
  return tasks;
}

function parseStyle(arg: string): [string, string][] | null {
  if (/url\s*\(|expression\s*\(|image-set|@import|[{}<>\\]/i.test(arg)) return null;
  const decls: [string, string][] = [];
  for (const part of arg.split(';')) {
    if (!part.trim()) continue;
    const i = part.indexOf(':');
    if (i < 1) return null;
    const prop = part.slice(0, i).trim().toLowerCase();
    const value = part.slice(i + 1).trim().replace(/\s*!important$/i, '');
    if (!/^-?[a-z][a-z-]*$/.test(prop) || !value) return null;
    decls.push([prop, value]);
  }
  return decls.length ? decls : null;
}

/**
 * Parses one selector. Returns `null` for selectors this engine cannot run,
 * and `false` for plain CSS (no procedural step and no action).
 */
export function parseProcedural(selector: string): ProceduralSelector | null | false {
  const pseudos = topLevelPseudos(selector);
  if (!pseudos) return null;
  const tasks: Task[] = [];
  let action: Action = { type: 'hide' };
  let cursor = 0;
  let procedural = false;

  for (const [i, p] of pseudos.entries()) {
    let task: Task | null = null;
    const op = OPS[p.name] ?? (MAYBE_PROCEDURAL[p.name] && containsProcedural(p.arg) ? MAYBE_PROCEDURAL[p.name] : null);
    if (ACTIONS.has(p.name)) {
      if (i !== pseudos.length - 1 || selector.slice(p.end).trim()) return null;
      if (p.name === 'remove') {
        if (p.arg.trim()) return null;
        action = { type: 'remove' };
      } else if (p.name === 'style') {
        const decls = parseStyle(p.arg);
        if (!decls) return null;
        action = { type: 'style', decls };
      } else {
        const names = unquote(p.arg);
        if (!names) return null;
        action = { type: p.name as 'remove-attr' | 'remove-class', names };
      }
    } else if (op) {
      task = taskFor(op, p);
      if (!task) return null;
    } else {
      continue; // native pseudo-class; stays in the CSS text
    }
    const native = nativeTasks(selector.slice(cursor, p.start), tasks.length === 0);
    if (!native) return null;
    tasks.push(...native);
    if (task) tasks.push(task);
    cursor = p.end;
    procedural = true;
  }
  if (!procedural) return false;
  const tail = nativeTasks(selector.slice(cursor), tasks.length === 0);
  if (!tail) return null;
  tasks.push(...tail);
  if (!tasks.length) return null;
  return { tasks, action };
}

function containsProcedural(arg: string): boolean {
  return (topLevelPseudos(arg) ?? []).some((p) => p.name in OPS || ACTIONS.has(p.name) || (p.name in MAYBE_PROCEDURAL && containsProcedural(p.arg)));
}

function taskFor(op: string, p: Pseudo): Task | null {
  const arg = p.arg.trim();
  switch (op) {
    case 'has-text': {
      const text = unquote(arg);
      if (!text || !validText(text)) return null;
      return { op, text };
    }
    case 'upward': {
      if (/^\d+$/.test(arg)) {
        const n = Number(arg);
        return n >= 1 && n <= 256 ? { op, n, css: '' } : null;
      }
      return arg ? { op, n: 0, css: arg } : null;
    }
    case 'matches-css': {
      const i = arg.indexOf(':');
      if (i < 1) return null;
      const pseudo = p.name.endsWith('-before') ? '::before' : p.name.endsWith('-after') ? '::after' : null;
      const value = unquote(arg.slice(i + 1));
      if (!validText(value)) return null;
      return { op, pseudo, prop: arg.slice(0, i).trim(), value };
    }
    case 'min-text-length': {
      const n = Number(arg);
      return Number.isInteger(n) && n >= 0 ? { op, n } : null;
    }
    case 'xpath':
      return arg ? { op, expr: arg } : null;
    case 'has':
    case 'not': {
      const inner: ProceduralSelector[] = [];
      for (const part of splitSelectorList(arg)) {
        const parsed = parseProcedural(part);
        if (parsed === null) return null;
        if (parsed && parsed.action.type !== 'hide') return null;
        inner.push(parsed || { tasks: [{ op: 'query', css: part }], action: { type: 'hide' } });
      }
      return inner.length ? { op, inner } : null;
    }
  }
  return null;
}

/** `/re/flags` is a regex (must compile); anything else is a plain substring. */
function validText(text: string): boolean {
  const m = /^\/(.+)\/([imsu]*)$/s.exec(text);
  if (!m) return true;
  try {
    new RegExp(m[1]!, m[2]);
    return true;
  } catch {
    return false;
  }
}

/** Native CSS fragments a selector relies on (validated by the compiler). */
export function nativeFragments(sel: ProceduralSelector): string[] {
  const out: string[] = [];
  for (const t of sel.tasks) {
    if (t.op === 'query' || t.op === 'match') out.push(t.css);
    else if (t.op === 'upward' && t.css) out.push(t.css);
    else if (t.op === 'has' || t.op === 'not') for (const s of t.inner) out.push(...nativeFragments(s));
  }
  return out;
}

// ── Runtime ─────────────────────────────────────────────────────────────────

function textMatcher(text: string): (s: string) => boolean {
  const m = /^\/(.+)\/([imsu]*)$/s.exec(text);
  if (m) {
    const re = new RegExp(m[1]!, m[2]);
    return (s) => re.test(s);
  }
  return (s) => s.includes(text);
}

function valueMatcher(value: string): (s: string) => boolean {
  if (/^\/.+\/[imsu]*$/s.test(value)) return textMatcher(value);
  if (value.includes('*')) {
    const re = new RegExp(`^${value.split('*').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
    return (s) => re.test(s);
  }
  return (s) => s === value;
}

type Step = (input: Element[] | null, root: Document) => Element[];

/**
 * Compiles a parsed selector into a function from a root to matched elements.
 * With `self`, the selector is tested against the root element itself (for
 * `:not()`), so a leading CSS step filters instead of querying descendants.
 */
export function compileSelector(sel: ProceduralSelector, self = false): (root: Document | Element) => Element[] {
  const steps: Step[] = sel.tasks.map((t, i): Step => {
    if (self && i === 0 && t.op === 'query') t = { op: 'match', css: t.css };
    switch (t.op) {
      case 'query':
        return (input, doc) => {
          if (!input) return [...doc.querySelectorAll(t.css)];
          const out = new Set<Element>();
          for (const el of input) for (const m of el.querySelectorAll(t.css)) out.add(m);
          return [...out];
        };
      case 'match':
        return (input) => (input ?? []).filter((el) => el.matches(t.css));
      case 'has-text': {
        const test = textMatcher(t.text);
        return (input, doc) => (input ?? [...doc.querySelectorAll('*')]).filter((el) => test(el.textContent ?? ''));
      }
      case 'min-text-length':
        return (input, doc) => (input ?? [...doc.querySelectorAll('*')]).filter((el) => (el.textContent ?? '').length >= t.n);
      case 'upward':
        return (input) => {
          const out = new Set<Element>();
          for (const el of input ?? []) {
            let a: Element | null = el;
            if (t.css) a = el.parentElement?.closest(t.css) ?? null;
            else for (let i = 0; a && i < t.n; i++) a = a.parentElement;
            if (a) out.add(a);
          }
          return [...out];
        };
      case 'matches-css': {
        const test = valueMatcher(t.value);
        return (input, doc) =>
          (input ?? [...doc.querySelectorAll('*')]).filter((el) =>
            test(getComputedStyle(el, t.pseudo).getPropertyValue(t.prop).trim()),
          );
      }
      case 'xpath':
        return (input, doc) => {
          const out = new Set<Element>();
          for (const ctx of input ?? [doc]) {
            const r = doc.evaluate(t.expr, ctx, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
            for (let i = 0; i < r.snapshotLength; i++) {
              const n = r.snapshotItem(i);
              if (n instanceof Element) out.add(n);
            }
          }
          return [...out];
        };
      case 'has': {
        const inner = t.inner.map((s) => compileSelector(s));
        return (input, doc) =>
          (input ?? [...doc.querySelectorAll('*')]).filter((el) => inner.some((run) => run(el).length > 0));
      }
      case 'not': {
        const inner = t.inner.map((s) => compileSelector(s, true));
        return (input, doc) =>
          (input ?? [...doc.querySelectorAll('*')]).filter((el) => !inner.some((run) => run(el).includes(el)));
      }
    }
  });
  return (root) => {
    const doc = root instanceof Document ? root : root.ownerDocument;
    let cur: Element[] | null = root instanceof Document ? null : [root];
    for (const step of steps) {
      cur = step(cur, doc);
      if (!cur.length) return [];
    }
    return cur ?? [];
  };
}

/**
 * Applies the selectors to `doc` now and whenever the DOM changes (throttled).
 * Returns a function that stops observing.
 */
export function runProcedural(selectors: string[], doc: Document = document): () => void {
  const filters: { run: (root: Document) => Element[]; action: Action }[] = [];
  for (const s of selectors) {
    try {
      const parsed = parseProcedural(s);
      if (parsed) filters.push({ run: compileSelector(parsed), action: parsed.action });
    } catch {
      /* invalid regex or selector: skip this filter */
    }
  }
  if (!filters.length) return () => {};

  const apply = (el: Element, action: Action) => {
    const style = (el as HTMLElement).style;
    switch (action.type) {
      case 'hide':
        style?.setProperty('display', 'none', 'important');
        break;
      case 'remove':
        el.remove();
        break;
      case 'style':
        for (const [p, v] of action.decls) style?.setProperty(p, v, 'important');
        break;
      case 'remove-attr':
        for (const n of action.names.split('|')) el.removeAttribute(n.trim());
        break;
      case 'remove-class':
        for (const n of action.names.split('|')) el.classList.remove(n.trim());
        break;
    }
  };

  const pass = () => {
    for (const f of filters) {
      let matched: Element[];
      try {
        matched = f.run(doc);
      } catch {
        continue;
      }
      for (const el of matched) apply(el, f.action);
    }
  };

  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = () => {
    if (timer === null) timer = setTimeout(() => ((timer = null), pass()), 100);
  };
  const observer = new MutationObserver(schedule);
  observer.observe(doc, { childList: true, subtree: true, characterData: true });
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', pass, { once: true });
  pass();
  return () => {
    observer.disconnect();
    if (timer !== null) clearTimeout(timer);
  };
}

/** Elements a procedural selector matches in `doc` now (0 when it is invalid or removes what it matches). */
export function countProcedural(selector: string, doc: Document = document): number {
  try {
    const parsed = parseProcedural(selector);
    return parsed ? compileSelector(parsed)(doc).length : 0;
  } catch {
    return 0;
  }
}
