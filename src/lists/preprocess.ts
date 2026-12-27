/**
 * Filter-list preprocessing: `!#if` / `!#else` / `!#endif` conditionals and
 * `!#include` directives, as used by uBlock Origin and AdGuard lists.
 */

/** Environment tokens Velum's Chromium MV3 build answers `true` to. */
export const CHROMIUM_MV3_ENV: ReadonlySet<string> = new Set([
  'env_chromium',
  'env_mv3',
  'cap_user_stylesheet',
  'ext_ublock',
]);

/**
 * The tokens Firefox answers to: for the HTML filters of the bundled lists (their
 * other filters are compiled once, for both browsers) and for the user's filters there.
 */
export const FIREFOX_ENV: ReadonlySet<string> = new Set([
  'env_firefox',
  'cap_html_filtering',
  'cap_user_stylesheet',
  'ext_ublock',
]);

/**
 * Evaluates a `!#if` expression. Supports `!`, `&&`, `||` and parentheses;
 * unknown tokens are false (matches uBO behaviour).
 */
export function evalCondition(expr: string, env: ReadonlySet<string>): boolean {
  const tokens = expr.match(/!|&&|\|\||\(|\)|[\w.-]+/g) ?? [];
  let pos = 0;

  const parseOr = (): boolean => {
    let v = parseAnd();
    while (tokens[pos] === '||') {
      pos++;
      const r = parseAnd();
      v = v || r;
    }
    return v;
  };
  const parseAnd = (): boolean => {
    let v = parseNot();
    while (tokens[pos] === '&&') {
      pos++;
      const r = parseNot();
      v = v && r;
    }
    return v;
  };
  const parseNot = (): boolean => {
    if (tokens[pos] === '!') {
      pos++;
      return !parseNot();
    }
    if (tokens[pos] === '(') {
      pos++;
      const v = parseOr();
      if (tokens[pos] === ')') pos++;
      return v;
    }
    const tok = tokens[pos++];
    return tok !== undefined && env.has(tok);
  };

  return tokens.length ? parseOr() : false;
}

/** Drops lines excluded by `!#if` blocks. Nested blocks are supported. */
export function applyConditionals(text: string, env: ReadonlySet<string>): string {
  const out: string[] = [];
  // Each stack entry: is the current branch active?
  const stack: boolean[] = [];
  const active = () => stack.every(Boolean);

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('!#if ')) {
      stack.push(evalCondition(line.slice(5), env));
      continue;
    }
    if (line === '!#else') {
      if (stack.length) stack[stack.length - 1] = !stack[stack.length - 1];
      continue;
    }
    if (line === '!#endif') {
      stack.pop();
      continue;
    }
    if (active()) out.push(raw);
  }
  return out.join('\n');
}

/**
 * Inlines `!#include <path>` directives. Only same-directory relative paths
 * are honoured (as in uBO); `fetchText` resolves them.
 */
export async function resolveIncludes(
  text: string,
  baseUrl: string,
  fetchText: (url: string) => Promise<string>,
  depth = 0,
): Promise<string> {
  if (depth > 3 || !text.includes('!#include ')) return text;
  const parts: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^!#include\s+(\S+)/.exec(line.trim());
    if (!m?.[1]) {
      parts.push(line);
      continue;
    }
    const url = new URL(m[1], baseUrl);
    const base = new URL(baseUrl);
    if (url.origin !== base.origin) continue;
    const child = await fetchText(url.href);
    parts.push(await resolveIncludes(child, url.href, fetchText, depth + 1));
  }
  return parts.join('\n');
}
