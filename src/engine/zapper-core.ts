/**
 * Element zapper: the DOM-free part.
 *
 * The picker (`entrypoints/zapper.ts`) describes the chosen element and its
 * ancestors; this module turns that description into CSS selectors of varying
 * precision, ranks them by how many elements they match, and checks selectors
 * before they are stored as the user's own hiding rules.
 */

/** What the picker knows about one element on the path from the target up. */
export interface ElementInfo {
  /** Lower-case tag name. */
  tag: string;
  id?: string;
  classes: string[];
  /** 1-based position among siblings with the same tag. */
  nth: number;
  /** Number of siblings with the same tag, the element included. */
  ofType: number;
}

/** Most user hiding rules kept per site. */
export const MAX_RULES_PER_SITE = 200;
/** Longest selector accepted as a user rule. */
export const MAX_SELECTOR_LENGTH = 500;

/** Escapes a class name or id for use in a selector (CSS.escape, for ASCII). */
export function cssIdent(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    const code = ch.charCodeAt(0);
    const digit = code >= 0x30 && code <= 0x39;
    if (code === 0) out += '�';
    else if (code < 0x20 || code === 0x7f) out += `\\${code.toString(16)} `;
    else if (digit && (i === 0 || (i === 1 && value[0] === '-'))) out += `\\${code.toString(16)} `;
    else if (i === 0 && ch === '-' && value.length === 1) out += '\\-';
    else if (code >= 0x80 || digit || ch === '-' || ch === '_' || /[a-zA-Z]/.test(ch)) out += ch;
    else out += `\\${ch}`;
  }
  return out;
}

/**
 * Whether a class name or id looks stable enough to select by: generated
 * names (CSS-in-JS hashes, CSS-module suffixes, framework ids, long numbers)
 * change between builds or page views.
 */
export function isStableToken(token: string, kind: 'class' | 'id'): boolean {
  if (!token || token.length > 48) return false;
  if (/^(?:css|sc|jsx|emotion|styled|svelte|astro|tw)-[a-z0-9]+$/i.test(token)) return false;
  if (/__[A-Za-z0-9_-]{5,}$/.test(token) && /\d/.test(token.slice(token.lastIndexOf('__')))) return false;
  // A bare hash: letters and digits mixed, no separators.
  if (/^[A-Za-z0-9]{6,}$/.test(token) && (token.match(/\d/g)?.length ?? 0) >= 3 && /[A-Za-z]/.test(token)) {
    if (!/^[a-z]+\d+x\d+$/i.test(token)) return false; // keep sizes such as `ad300x250`
  }
  if (kind === 'id' && (/[:]/.test(token) || /\d{5,}/.test(token))) return false;
  return true;
}

const stableClasses = (el: ElementInfo) => el.classes.filter((c) => isStableToken(c, 'class'));
const stableId = (el: ElementInfo) => (el.id && isStableToken(el.id, 'id') ? el.id : undefined);
const classPart = (classes: string[]) => classes.map((c) => `.${cssIdent(c)}`).join('');

/** One step of a structural path: tag, stable classes, and position when needed. */
function step(el: ElementInfo): string {
  const id = stableId(el);
  if (id) return `#${cssIdent(id)}`;
  const nth = el.ofType > 1 ? `:nth-of-type(${el.nth})` : '';
  return `${el.tag}${classPart(stableClasses(el))}${nth}`;
}

/**
 * Candidate selectors for `chain[0]`, the chosen element; `chain[1..]` are its
 * ancestors up to, but not including, `<html>`. The list is unordered; the
 * picker counts matches and ranks it with `rankCandidates`.
 */
export function selectorCandidates(chain: ElementInfo[]): string[] {
  const [el] = chain;
  if (!el) return [];
  const out = new Set<string>();
  const classes = stableClasses(el);
  const id = stableId(el);

  for (const c of classes.slice(0, 3)) out.add(`${el.tag}.${cssIdent(c)}`);
  if (classes.length > 1) out.add(`${el.tag}${classPart(classes)}`);
  if (id) out.add(`#${cssIdent(id)}`);

  // Scoped by the nearest ancestor with a stable id or classes.
  const own = id ? `#${cssIdent(id)}` : classes.length ? `${el.tag}${classPart(classes)}` : '';
  const parent = chain[1];
  if (own && parent && parent.tag !== 'body') {
    const pid = stableId(parent);
    const pcls = stableClasses(parent);
    if (pid) out.add(`#${cssIdent(pid)} > ${own}`);
    else if (pcls.length) out.add(`${parent.tag}${classPart(pcls)} > ${own}`);
  }

  // Structural path from the nearest ancestor with a stable id (or from body).
  const path: string[] = [];
  for (const node of chain) {
    if (node.tag === 'body') {
      path.unshift('body');
      break;
    }
    path.unshift(step(node));
    if (stableId(node)) break;
  }
  out.add(path.join(' > '));
  return [...out];
}

export interface Candidate {
  selector: string;
  /** Elements the selector matches on the page (the chosen one included). */
  count: number;
}

/**
 * Orders candidates from broad (matches the most elements) to precise, keeps
 * the shortest selector for each match count, and drops those that match
 * nothing.
 */
export function rankCandidates(candidates: Candidate[]): Candidate[] {
  const best = new Map<number, Candidate>();
  for (const c of candidates) {
    if (c.count < 1) continue;
    const held = best.get(c.count);
    if (!held || c.selector.length < held.selector.length) best.set(c.count, c);
  }
  return [...best.values()].sort((a, b) => b.count - a.count);
}

/** Initial slider position: the broadest selector that matches only the chosen element, else the most precise one. */
export function defaultCandidate(ranked: Candidate[]): number {
  const unique = ranked.findIndex((c) => c.count === 1);
  return unique >= 0 ? unique : ranked.length - 1;
}

/**
 * Whether a string is acceptable as a stored hiding rule. The picker checks
 * that it parses; this guards the background, which has no DOM, against
 * anything that could break out of the `selector{…}` rule it is placed in.
 */
export function isSafeSelector(selector: unknown): selector is string {
  return (
    typeof selector === 'string' &&
    selector.trim().length > 0 &&
    selector.length <= MAX_SELECTOR_LENGTH &&
    !/[{};]|\/\*|<\/?style|^\s*@/i.test(selector)
  );
}

/** One `display:none` rule per selector, so a selector that fails to parse voids only itself. */
export const hidingCss = (selectors: readonly string[]) =>
  selectors.map((sel) => `${sel}{display:none!important}`).join('\n');
