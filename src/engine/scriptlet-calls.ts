/**
 * Which scriptlet a filter calls, and with which arguments. Shared by the list
 * compiler, the runtime parser of the user's own filters and the validator of
 * filter updates.
 *
 * AdGuard Scriptlets knows most uBlock Origin scriptlets under `ubo-*` names,
 * but takes positional arguments only: uBlock Origin's named ones
 * (`…, propsToMatch, /api`) would be read as whatever stands at that position,
 * and the call would silently do nothing. `uboCall` rewrites such calls, maps
 * the scriptlets the library implements under its own names, and returns null
 * for every form it cannot carry over exactly: a skipped filter is counted and
 * reported, a misread one is not.
 *
 * AdGuard writes its lists in the same syntax with its own positional arguments
 * (`+js(set-cookie, a, 1, /, example.com)`); those go to the library unchanged.
 *
 * Exceptions (`#@#+js(…)`) go through the same function, since a call is
 * identified by its translated form.
 */

/** `[name, ...args]`; serialised with JSON.stringify as the call's identity. */
export type ScriptletCall = [string, ...string[]];

/**
 * Scriptlets that can do anything on a page: only lists Velum trusts and the
 * user's own filters may call them. Always asked about the resolved name, as
 * uBlock Origin has short names for them (`rpnt`) that do not say so.
 */
export const isTrustedOnly = (name: string) => /^(?:ubo-)?trusted-/.test(name);

// ── Argument helpers ────────────────────────────────────────────────────────

/** uBlock Origin's named arguments (`name, value` pairs) from position `from`; null when one is not in `allowed`. */
function named(args: string[], from: number, allowed: string[] = []): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (let i = from; i < args.length; i += 2) {
    const name = args[i]!;
    if (!name) {
      if (args[i + 1]) return null;
      continue;
    }
    if (!allowed.includes(name) || args[i + 1] === undefined) return null;
    out[name] = args[i + 1]!;
  }
  return out;
}

/** Drops empty arguments at the end, so that equal calls are written the same. */
function trimmed(name: string, args: string[]): ScriptletCall {
  let end = args.length;
  while (end > 0 && !args[end - 1]) end--;
  return [name, ...args.slice(0, end)];
}

/** The library matches requests by address and properties too, but cannot turn a test round (`!…`). */
const isRequestMatch = (s: string) => !/(?:^|\s)(?:\w+:)?!/.test(s);

const isRegex = (s: string) => /^\/.+\/[gimsu]*$/.test(s);

/** Values that name a function or an empty object rather than a string. */
const CONSTANTS: Record<string, string> = {
  undefined: 'undefined',
  false: 'false',
  true: 'true',
  null: 'null',
  '[]': 'emptyArr',
  emptyArr: 'emptyArr',
  '{}': 'emptyObj',
  emptyObj: 'emptyObj',
  noopFunc: 'noopFunc',
  trueFunc: 'trueFunc',
  falseFunc: 'falseFunc',
  throwFunc: 'throwFunc',
};

/** The library refuses larger numbers (and so does uBlock Origin outside `json:`). */
const MAX_NUMBER = 32767;

/** The JSON text of a trusted `json:…` or `{"value": …}` argument; undefined when it is neither. */
function jsonValue(raw: string): string | undefined {
  try {
    if (raw.startsWith('json:')) return JSON.stringify(JSON.parse(raw.slice(5)));
    if (raw.startsWith('{') && raw.endsWith('}')) return JSON.stringify((JSON.parse(raw) as { value?: unknown }).value);
  } catch {
    /* not JSON */
  }
  return undefined;
}

/**
 * Where a JSONPath expression assigns (`.ads=false`, `$+={…}`), or -1 when it
 * removes what it matches. Comparisons sit in brackets or quotes.
 */
export function assignmentAt(expression: string): number {
  let quote = '';
  let depth = 0;
  for (let i = 0; i < expression.length; i++) {
    const c = expression[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if ('[{('.includes(c)) depth++;
    else if (']})'.includes(c)) depth--;
    else if (c === '=' && !depth) return i;
  }
  return -1;
}

/**
 * `matches, <word>` spares uBlock Origin the work on texts without the word. It
 * can be left out when the expression itself matches nothing in such texts.
 */
const isImplied = (matches: string, expression: string) => {
  const word = /^\/?([\w-]+)\/?$/.exec(matches)?.[1];
  return word !== undefined && expression.includes(word);
};

/** A JSONPath expression as the library reads it, or null when it reads it differently. */
function jsonPath(expression: string): string | null {
  // Paths start with `$`, `.` or a filter; the library has no `..` inside filters.
  if (!/^(?:\$|\.|\[\?)/.test(expression) || expression.includes('[?..')) return null;
  const at = assignmentAt(expression);
  if (at < 0) return expression;
  const value = expression.slice(at + 1);
  try {
    JSON.parse(value);
  } catch {
    return null;
  }
  // `+=` merges an object; after a plain `=` strings and objects need the `json:` marker.
  return expression[at - 1] === '+' ? expression : `${expression.slice(0, at)}=json:${value}`;
}

/**
 * Whether Velum's own `velumEditObject` reads a query. It knows all of uBlock Origin's syntax but
 * `=call(…)`, which runs functions named in the filter.
 */
function isOwnQuery(query: string, trusted: boolean): boolean {
  if (!/^(?:v2:)?[$@.[]/.test(query)) return false;
  const at = assignmentAt(query);
  if (at < 0) return true;
  const value = query.slice(at + 1);
  try {
    const repl = /^repl\((.+)\)$/.exec(value);
    const parsed = JSON.parse(repl ? repl[1]! : value) as Record<string, unknown> | null;
    if (repl && typeof parsed?.replacement !== 'string') return false;
    if (repl && typeof parsed?.regex === 'string') new RegExp(parsed.regex, parsed.flags as string | undefined);
    else if (repl && typeof parsed?.pattern !== 'string') return false;
    return trusted;
  } catch {
    return false;
  }
}

// ── Scriptlets ──────────────────────────────────────────────────────────────

type Translate = (args: string[]) => ScriptletCall | null;

/** `json-edit` in a form the library cannot read. */
const ownJsonEdit =
  (trusted: boolean): Translate =>
  ([query = '', ...rest]) =>
    isOwnQuery(query, trusted) && named(rest, 0, ['matches'])
      ? trimmed(trusted ? 'ubo-trusted-json-edit-object' : 'ubo-json-edit-object', [query, ...rest])
      : null;

const editInbound =
  (name: string, trusted: boolean): Translate =>
  ([path = '', position = '', query = '', ...rest]) =>
    path && /^-?\d+$/.test(position) && isOwnQuery(query, trusted) && named(rest, 0) ? [name, path, position, query] : null;

const jsonLines =
  (name: string, trusted: boolean): Translate =>
  ([query = '', ...rest]) =>
    isOwnQuery(query, trusted) && named(rest, 0, ['propsToMatch', 'jsonExtract']) ? trimmed(name, [query, ...rest]) : null;

const preventDomBypass: Translate = ([path = '', functions = '', ...rest]) =>
  path && named(rest, 0) ? trimmed('ubo-trusted-prevent-dom-bypass', [path, functions]) : null;

const overrideMethod: Translate = ([path = '', selector = '', result = '', ...rest]) =>
  path && named(rest, 0) && ['', 'throw', 'undefined', 'true', 'false', 'null'].includes(result)
    ? trimmed('ubo-trusted-override-element-method', [path, selector, result])
    : null;

/** HTML that brings scripts along: Velum never runs code that arrives as text (`velumCreateHtml` checks again). */
const ACTIVE_HTML = /<(?:script|base|meta|link|object|embed)\b|[\s"'/]on\w+\s*=|\bsrcdoc\s*=|javascript:/i;

const createHtml: Translate = ([selector = '', html = '', duration = '', ...rest]) => {
  if (!selector || !html || ACTIVE_HTML.test(html)) return null;
  // `…, runAt, complete` without the empty duration before it: uBlock Origin reads neither.
  if (!/^\d*$/.test(duration)) return rest.length === 1 ? ['ubo-trusted-create-html', selector, html] : null;
  return named(rest, 0, ['limit', 'runAt']) && trimmed('ubo-trusted-create-html', [selector, html, duration, ...rest]);
};

/** `json-edit*` and `trusted-json-edit*`: an assignment needs the library's `trusted-json-set*`. */
const jsonEdit =
  (prune: string, set: string, request: boolean, trusted: boolean): Translate =>
  ([expression = '', ...rest]) => {
    const extra = named(rest, 0, [request ? 'propsToMatch' : 'matches']);
    const url = extra?.propsToMatch ?? '';
    const path = jsonPath(expression);
    if (!extra || !path || !isRequestMatch(url)) return null;
    if (extra.matches && !isImplied(extra.matches, expression)) return null;
    if (assignmentAt(expression) < 0) return trimmed(prune, [path, '', url]);
    if (!trusted) return null;
    return request ? trimmed(set, [path, '', '', url]) : trimmed(set, ['JSON.parse', path]);
  };

const jsonPrune =
  (name: string): Translate =>
  ([paths = '', needles = '', ...rest]) => {
    const extra = named(rest, 0, ['propsToMatch', 'stackToMatch']);
    if (!extra || !isRequestMatch(extra.propsToMatch ?? '')) return null;
    return trimmed(name, [paths, needles, extra.propsToMatch ?? '', extra.stackToMatch ?? '']);
  };

const COOKIE_OPTIONS = ['domain', 'reload', 'dontOverwrite'];

const NODE_TEXT_OPTIONS = ['condition', 'includes', 'excludes', 'sedCount', 'stay', 'quitAfter'];

/** Options are read by Velum's own implementation, which takes them by name; `stay` may stand alone. */
const nodeText =
  (name: string, positional: number): Translate =>
  (args) => {
    const options = args.slice(positional);
    // AdGuard's own form: the elements to look in, as a selector.
    if (positional === 2 && options.length === 1 && options[0] && !NODE_TEXT_OPTIONS.includes(options[0])) {
      return ['remove-node-text', ...args];
    }
    if (options.length % 2 && options.at(-1) === 'stay') options.push('1');
    if (!args[0] || !named(options, 0, NODE_TEXT_OPTIONS)) return null;
    return trimmed(name, [...args.slice(0, positional), ...options]);
  };

const replaceResponse =
  (name: string): Translate =>
  ([pattern = '', replacement = '', url = '', ...rest]) =>
    pattern && named(rest, 0) && isRequestMatch(url) ? [name, pattern, replacement, url] : null;

const setConstant: Translate = ([chain = '', raw = '', ...rest]) => {
  if (!chain || !named(rest, 0)) return null;
  // Functions and empty objects have names only the plain scriptlet knows.
  if (Object.hasOwn(CONSTANTS, raw)) return ['ubo-set-constant', chain, CONSTANTS[raw]!];
  if (raw === '' || raw === "''") return ['trusted-set-constant', chain, '""'];
  const value = /^-?\d+$/.test(raw) ? raw : jsonValue(raw);
  if (value === undefined) return null;
  if (/^-?[\d.]+(?:e[+-]?\d+)?$/i.test(value) && Math.abs(Number(value)) > MAX_NUMBER) return null;
  return ['trusted-set-constant', chain, value];
};

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

const setCookie =
  (trusted: boolean): Translate =>
  (args) => {
    const [name = '', value = ''] = args;
    const offset = trusted ? (args[2] ?? '') : '';
    const at = trusted ? 3 : 2;
    // AdGuard's own form gives the domain right after the path.
    const positional = args.length === at + 2 && !COOKIE_OPTIONS.includes(args[at + 1]!);
    const extra = positional ? { domain: args[at + 1]! } : named(args, at + 1, trusted ? ['domain', 'reload'] : ['reload']);
    if (!extra || !name || /[;=]/.test(name) || value.includes(';')) return null;
    if (extra.domain?.startsWith('/')) return null;
    // Expiring now is how a trusted filter deletes a cookie.
    if (offset === '0') return extra.reload ? null : ['ubo-remove-cookie', `/^${escapeRegex(name)}$/`];
    const path = args[at] || '/';
    if (path !== '/' && path !== 'none') return null;
    const target = `${trusted ? 'trusted-' : ''}set-cookie${extra.reload ? '-reload' : ''}`;
    const domain = (extra.domain ?? '').replace(/^\./, '');
    return trimmed(target, trusted ? [name, value, offset, path, domain] : [name, value, path, domain]);
  };

const setStorage =
  (which: 'local' | 'session'): Translate =>
  ([key = '', value = '', ...rest]) => {
    if (!key || value === '$remove$' || !named(rest, 0)) return null;
    const written = value === 'emptyArr' ? '[]' : value === 'emptyObj' ? '{}' : value;
    return [`trusted-set-${which}-storage-item`, key, written];
  };

const replaceArgument: Translate = ([chain = '', position = '', raw = '', ...rest]) => {
  const extra = named(rest, 0, ['condition']);
  if (!extra || !chain || !/^\d+$/.test(position)) return null;
  let value: string;
  if (raw.startsWith('repl:/')) {
    // `repl:/regex/replacement/flags`: the library knows no flag but `g`.
    const m = /^repl:(\/(?:[^/\\]|\\.)+\/(?:[^/\\]|\\[^/])*\/)(g?)$/.exec(raw);
    if (!m) return null;
    value = `replace:${m[1]}${m[2]}`;
  } else if (raw === '' || raw === "''") value = 'json:""';
  else if (Object.hasOwn(CONSTANTS, raw)) value = CONSTANTS[raw]!;
  else if (/^-?\d+$/.test(raw)) value = raw;
  else {
    const json = jsonValue(raw);
    if (json === undefined) return null;
    value = `json:${json}`;
  }
  // uBlock Origin tests objects as `[object …]`, the library as JSON.
  if (/\[object/.test(extra.condition ?? '')) return null;
  return trimmed('trusted-replace-argument', [chain, position, value, extra.condition ?? '']);
};

const replaceOutboundText: Translate = ([chain = '', pattern = '', replacement = '', ...rest]) => {
  const extra = named(rest, 0, ['encoding']);
  if (!extra || !chain || !pattern || replacement.startsWith('json:')) return null;
  if (extra.encoding && extra.encoding !== 'base64') return null;
  return trimmed('trusted-replace-outbound-text', [chain, pattern, replacement, extra.encoding ?? '']);
};

const suppressMethod: Translate = ([chain = '', signature = '', how = '', stack = '', ...rest]) => {
  if (!chain || !signature || !named(rest, 0) || stack.startsWith('!')) return null;
  if (how && how !== 'prevent' && how !== 'abort') return null;
  // uBlock Origin splits at every `|`, even inside a pattern.
  const parts = signature.split(/\s*\|\s*/).map((part) => {
    if (part === '') return ' ';
    if (/^(?:false|true|null|undefined)$/.test(part)) return part;
    const text = /^"(.+)"$/.exec(part)?.[1] ?? (isRegex(part) ? part : null);
    // Elements reach a pattern as `[object …]`, which the library never tests.
    if (text === null || text.includes('[object')) return null;
    if (isRegex(text)) return text;
    return /["\\|]/.test(text) ? null : `"${text}"`;
  });
  if (parts.some((p) => p === null)) return null;
  // The library's default is to throw; uBlock Origin's is to do nothing.
  return trimmed('trusted-suppress-native-method', [chain, parts.join('|'), how || 'prevent', stack]);
};

const clickElement: Translate = ([selectors = '', match = '', delay = '', ...rest]) => {
  // Delays between the steps, other separators and visibility checks are uBlock Origin's own.
  const steps = selectors.split(',').map((s) => s.trim());
  if (!named(rest, 0) || !steps[0] || /^[;|]/.test(selectors)) return null;
  if (steps.some((s) => /^\d+$/.test(s) || /^(?:!|xpath:|when-visible:)/.test(s))) return null;
  if (delay && !(/^\d+$/.test(delay) && Number(delay) < 10_000)) return null;
  return trimmed('trusted-click-element', [selectors, match, delay]);
};

/** Response bodies uBlock Origin generates; anything else is the body itself. */
const GENERATED_BODY = /^(?:true|emptyObj|emptyArr|emptyStr|(?:length|war|join):.*)$/s;

const preventXhr: Translate = ([url = '', body = '', ...rest]) =>
  url && body && named(rest, 0) && isRequestMatch(url) && !GENERATED_BODY.test(body) ? ['trusted-prevent-xhr', url, body] : null;

const setAttr: Translate = ([selector = '', attr = '', value = '', ...rest]) =>
  selector && attr && named(rest, 0) ? ['trusted-set-attr', selector, attr, value] : null;

/** Velum's own implementation takes the options by name. */
const preventClipboard: Translate = (args) =>
  args[0] && named(args, 1, ['domAlert', 'excludeMatches', 'selectable']) ? ['ubo-trusted-prevent-clipboard-write', ...args] : null;

/** The plain scriptlet protects itself already, so `protect` adds nothing. */
const preventListener: Translate = ([type = '', listener = '', ...rest]) => {
  // AdGuard's own fifth argument (`noProtect`) comes after two empty ones.
  if (rest.length === 3 && !rest[0]) return ['ubo-aeld', type, listener, ...rest];
  const extra = named(rest, 0, ['protect', 'elements']);
  return extra && trimmed('ubo-aeld', [type, listener, ...(extra.elements ? ['elements', extra.elements] : [])]);
};

const renamed =
  (name: string): Translate =>
  (args) =>
    trimmed(name, args);

/** uBlock Origin's `as` option, under the names the library gives it. */
const WRAPPERS: Record<string, string> = {
  function: 'asFunction',
  callback: 'asCallback',
  resolved: 'asResolved',
  rejected: 'asRejected',
};

const setPlainConstant =
  (name: string): Translate =>
  (args) => {
    let rest = args.slice(2);
    // The library sets the value from the start and keeps it, so waiting is not needed.
    if (rest[0] === 'runAt') rest = rest.slice(2);
    if (!rest.length) return [name, ...args.slice(0, 2)];
    if (rest[0] !== 'as') return [name, ...args.slice(0, 2), ...rest];
    const wrapper = rest.length === 2 ? WRAPPERS[rest[1]!] : undefined;
    return wrapper ? [name, ...args.slice(0, 2), wrapper] : null;
  };

/** Every uBlock Origin name (without `.js`) whose call must be rewritten or checked. */
const UBO: Record<string, Translate> = {
  'json-prune-fetch-response': jsonPrune('ubo-json-prune-fetch-response'),
  'json-prune-xhr-response': jsonPrune('ubo-json-prune-xhr-response'),
  'json-edit': (args) => jsonEdit('ubo-json-edit', '', false, false)(args) ?? ownJsonEdit(false)(args),
  'json-edit-fetch-response': jsonEdit('ubo-json-edit-fetch-response', '', true, false),
  'json-edit-xhr-response': jsonEdit('ubo-json-edit-xhr-response', '', true, false),
  'trusted-json-edit': (args) => jsonEdit('ubo-json-edit', 'trusted-json-set', false, true)(args) ?? ownJsonEdit(true)(args),
  'trusted-json-edit-fetch-response': jsonEdit('ubo-json-edit-fetch-response', 'trusted-json-set-fetch-response', true, true),
  'trusted-json-edit-xhr-response': jsonEdit('ubo-json-edit-xhr-response', 'trusted-json-set-xhr-response', true, true),
  'jsonl-edit-xhr-response': jsonLines('ubo-jsonl-edit-xhr-response', false),
  'trusted-jsonl-edit-xhr-response': jsonLines('ubo-trusted-jsonl-edit-xhr-response', true),
  'edit-inbound-object': editInbound('ubo-edit-inbound-object', false),
  'trusted-edit-inbound-object': editInbound('ubo-trusted-edit-inbound-object', true),

  'trusted-prevent-dom-bypass': preventDomBypass,
  'trusted-override-element-method': overrideMethod,
  'trusted-create-html': createHtml,

  'remove-node-text': nodeText('ubo-remove-node-text', 2),
  rmnt: nodeText('ubo-remove-node-text', 2),
  'trusted-replace-node-text': nodeText('ubo-trusted-replace-node-text', 3),
  'trusted-rpnt': nodeText('ubo-trusted-replace-node-text', 3),
  'replace-node-text': nodeText('ubo-trusted-replace-node-text', 3),
  rpnt: nodeText('ubo-trusted-replace-node-text', 3),

  'trusted-replace-fetch-response': replaceResponse('trusted-replace-fetch-response'),
  'trusted-rpfr': replaceResponse('trusted-replace-fetch-response'),
  'trusted-replace-xhr-response': replaceResponse('ubo-trusted-replace-xhr-response'),

  'trusted-set-constant': setConstant,
  'trusted-set': setConstant,
  'set-constant': setPlainConstant('ubo-set-constant'),
  set: setPlainConstant('ubo-set'),

  'set-cookie': setCookie(false),
  'trusted-set-cookie': setCookie(true),
  'trusted-set-cookie-reload': (args) => {
    const [name = '', value = '', offset = '', path = '', ...rest] = args;
    return setCookie(true)([name, value, offset, path, 'reload', '1', ...rest]);
  },
  'trusted-set-local-storage-item': setStorage('local'),
  'trusted-set-session-storage-item': setStorage('session'),

  'trusted-set-attr': setAttr,
  'trusted-replace-argument': replaceArgument,
  'trusted-replace-outbound-text': replaceOutboundText,
  'trusted-suppress-native-method': suppressMethod,
  'trusted-click-element': clickElement,
  'trusted-prevent-xhr': preventXhr,

  'prevent-addEventListener': preventListener,
  'addEventListener-defuser': preventListener,
  aeld: preventListener,

  'prevent-bab': renamed('prevent-bab'),
  'bab-defuser': renamed('prevent-bab'),
  nobab: renamed('prevent-bab'),
  'prevent-xhr': renamed('ubo-no-xhr-if'),
  'prevent-window-open': renamed('ubo-nowoif'),
  'prevent-clipboard-write': preventClipboard,
};

/** Whether a scriptlet of this name is bundled at all, whatever the arguments. */
export function isKnownScriptlet(rawName: string, syntax: 'ubo' | 'adg', has: (name: string) => boolean): boolean {
  const name = rawName.trim();
  const bare = name.replace(/\.js$/, '');
  if (syntax === 'adg') return has(name);
  return Object.hasOwn(UBO, bare) || has(`ubo-${bare}`) || has(`ubo-${bare}.js`);
}

/**
 * The call a scriptlet filter makes, under a name `has` knows, or null when no
 * bundled scriptlet does what the filter asks for.
 */
export function resolveCall(
  rawName: string,
  args: string[],
  syntax: 'ubo' | 'adg',
  has: (name: string) => boolean,
): ScriptletCall | null {
  const name = rawName.trim();
  if (!name) return null;
  if (syntax === 'adg') return has(name) ? [name, ...args] : null;
  const bare = name.replace(/\.js$/, '');
  if (Object.hasOwn(UBO, bare)) {
    const call = UBO[bare]!(args);
    return call && has(call[0]) ? call : null;
  }
  const alias = [`ubo-${bare}`, `ubo-${bare}.js`].find(has);
  return alias ? [alias, ...args] : null;
}
