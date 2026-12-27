/**
 * Filters that change what a request gets instead of deciding whether it is
 * made. Firefox only: its `webRequest` can read a response and see the decision
 * on a request, which no Chromium rule can.
 *
 * - `$replace=/pattern/text/flags` edits the text of a response before the page reads it;
 * - `$redirect-rule=name` answers a request with an empty or harmless resource,
 *   but only when another filter blocks it;
 * - `@@||site^$cname` leaves out CNAME uncloaking on a site.
 *
 * The compilers turn each filter's address part into a rule condition
 * (`modifiers-compile.ts`); `modifiers.ts` matches the conditions with the
 * engine's own `RuleIndex`. This module is pure.
 */
import { pageCharset } from './html-filter-core';
import { prepareRequest, RuleIndex, type NetCondition, type NetRequest } from './webrequest-core';

interface Modifier {
  condition: NetCondition;
  /** The filter as written. */
  source: string;
  /** An exception (`@@`): takes back filters of the same value, or all of them when it names none. */
  except?: true;
  /** The value of `$replace` or `$redirect-rule`, as written; what an exception refers to. */
  value: string;
}

export interface ReplaceFilter extends Modifier {
  /** Absent in exceptions. */
  regex?: string;
  flags?: string;
  text?: string;
}

export interface RedirectFilter extends Modifier {
  /** Extension path of the resource; absent for `none` and in exceptions: the request stays blocked. */
  path?: string;
  /** The highest one applies (`name:10`). */
  priority?: number;
  important?: true;
}

/** `public/modifiers/<rulesetId>.json`, and the same of the user's filters. */
export interface ModifierData {
  replace: ReplaceFilter[];
  redirects: RedirectFilter[];
  /** Sites without CNAME uncloaking, matched against the address of the document. */
  noUncloak: { condition: NetCondition; source: string }[];
}

export const modifierFile = (rulesetId: string) => `/modifiers/${rulesetId}.json`;
export const modifierCount = (d: ModifierData) => d.replace.length + d.redirects.length + d.noUncloak.length;

// ── Values ──────────────────────────────────────────────────────────────────

/** Takes one backslash off where an odd number of them stands before `char`. */
const unescape = (s: string, char: '/' | '$' | ',') =>
  s.replace(new RegExp(`\\\\+(?=\\${char})`, 'g'), (run) => (run.length % 2 ? run.slice(1) : run));

/** The end of the part of `s` that starts at `from`: the next `char` that is not escaped, or the end. */
function endOf(s: string, from: number, char: string): number {
  for (let i = from; i < s.length; i++) {
    if (s[i] !== char) continue;
    let run = 0;
    while (s[i - 1 - run] === '\\') run++;
    if (run % 2 === 0) return i;
  }
  return s.length;
}

/** One part of `/pattern/text/flags`, and where the next one starts. As uBlock Origin, a part may be quoted. */
function partOf(s: string, from: number): { part: string; next: number; ended: boolean } {
  const start = from + /^\s*/.exec(s.slice(from))![0].length;
  const quote = s[start];
  if (quote === '"' || quote === "'" || quote === '`') {
    const end = endOf(s, start + 1, quote);
    if (end < s.length) {
      const after = end + 1 + /^\s*/.exec(s.slice(end + 1))![0].length;
      const inner = s.slice(start + 1, end).replace(new RegExp(`\\\\+(?=${quote})`, 'g'), (run) => (run.length % 2 ? run.slice(1) : run));
      if (s[after] === '/') return { part: inner, next: after + 1, ended: true };
    }
  }
  const end = endOf(s, start, '/');
  return { part: unescape(s.slice(start, end).trimEnd(), '/'), next: end + 1, ended: end < s.length };
}

/** Reads the value of `$replace`; null when it is not `/pattern/text/flags` with a pattern the browser can run. */
export function parseReplace(value: string): { regex: string; text: string; flags: string } | null {
  if (!value.startsWith('/')) return null;
  const pattern = partOf(value, 1);
  if (!pattern.ended || !pattern.part) return null;
  const text = partOf(value, pattern.next);
  if (!text.ended) return null;
  const bare = (s: string) => unescape(unescape(s, '$'), ',');
  const parsed = { regex: bare(pattern.part), text: bare(text.part), flags: value.slice(text.next) };
  try {
    new RegExp(parsed.regex, parsed.flags);
    return parsed;
  } catch {
    return null;
  }
}

/** `noopjs:10` → its name and priority. */
export function parseRedirect(value: string): { name: string; priority: number } {
  const m = /^(.*):(-?\d+)$/.exec(value);
  return m ? { name: m[1]!, priority: Number(m[2]) } : { name: value, priority: 0 };
}

// ── Responses ───────────────────────────────────────────────────────────────

const TEXT_TYPE =
  /^(?:text\/.+|audio\/(?:x-)?mpegurl|application\/(?:dash\+xml|(?:x-)?javascript|json|(?:x-)?mpegurl|vnd\.api\+json|vnd\.apple\.mpegurl(?:\.audio)?|xhtml\+xml|xml))$/;
const BINARY = new Set(['font', 'image', 'media', 'websocket']);

/** Whether a response may be read as text. */
export function isTextResponse(r: { type: string; method: string; statusCode?: number; contentType: string; disposition: string }): boolean {
  if (BINARY.has(r.type) || !['get', 'post'].includes(r.method) || !r.statusCode) return false;
  if (r.type !== 'script' && r.disposition && !/^\s*inline\b/i.test(r.disposition)) return false;
  const mime = r.contentType.split(';')[0]!.trim().toLowerCase();
  return !mime || TEXT_TYPE.test(mime);
}

export interface Replaced {
  body: Uint8Array;
  /** The filters that changed something. */
  by: ReplaceFilter[];
}

/** In these encodings an ASCII letter may be the second byte of another character. */
const ASCII_IN_CHARACTERS = /^(?:shift_jis|gbk|gb18030|big5)$/;

const isAscii = (s: string) => /^[\0-\x7f]*$/.test(s);

/**
 * Edits a response with the filters, in order; null when none of them finds
 * anything. A body that is UTF-8 is edited as text. Any other is edited byte by
 * byte, which is the same for filters in plain ASCII in every encoding where
 * ASCII characters stand for themselves; it is left alone in the rest.
 */
export function replaceIn(body: Uint8Array, filters: readonly ReplaceFilter[], contentType: string): Replaced | null {
  let text: string;
  let utf8 = true;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
  } catch {
    const charset = pageCharset(contentType, body);
    if (!charset || ASCII_IN_CHARACTERS.test(charset)) return null;
    utf8 = false;
    text = '';
    // In parts: a call takes only so many arguments.
    for (let i = 0; i < body.length; i += 8192) text += String.fromCharCode(...body.subarray(i, i + 8192));
  }
  const by = filters.filter((f) => {
    if (f.regex === undefined || (!utf8 && !isAscii(f.regex + f.text))) return false;
    const next = text.replace(new RegExp(f.regex, f.flags), f.text ?? '');
    if (next === text) return false;
    text = next;
    return true;
  });
  if (!by.length) return null;
  return { body: utf8 ? new TextEncoder().encode(text) : Uint8Array.from(text, (c) => c.charCodeAt(0)), by };
}

// ── Matching ────────────────────────────────────────────────────────────────

export type Sourced<T> = T & { rulesetId: string };

/** The modifier filters of several lists, ready for lookups. */
export class ModifierIndex {
  private readonly replace: Lookup<Sourced<ReplaceFilter>>;
  private readonly redirects: Lookup<Sourced<RedirectFilter>>;
  private readonly noUncloak: Lookup<{ condition: NetCondition; source: string }>;

  constructor(sources: readonly ({ rulesetId: string } & ModifierData)[]) {
    this.replace = new Lookup(sources.flatMap((s) => s.replace.map((f) => ({ ...f, rulesetId: s.rulesetId }))));
    this.redirects = new Lookup(sources.flatMap((s) => s.redirects.map((f) => ({ ...f, rulesetId: s.rulesetId }))));
    this.noUncloak = new Lookup(sources.flatMap((s) => s.noUncloak.map((f) => ({ ...f, rulesetId: s.rulesetId }))));
  }

  /** The `$replace` filters for the response of a request. */
  replaceFor(req: NetRequest): Sourced<ReplaceFilter>[] {
    const found = this.replace.find(req);
    const seen = new Set<string>();
    return kept(found).filter((f) => !seen.has(f.value) && !!seen.add(f.value));
  }

  /** Extension path of the resource a blocked request gets instead, if a `$redirect-rule` names one. */
  redirectFor(req: NetRequest): string | null {
    const found = this.redirects.find(req);
    if (!found.length) return null;
    const important = found.filter((f) => f.important && !f.except);
    const candidates = important.length ? important : kept(found);
    let best: RedirectFilter | null = null;
    for (const f of candidates) if (!best || (f.priority ?? 0) >= (best.priority ?? 0)) best = f;
    return best?.path ?? null;
  }

  /** Whether the site of the document that makes a request is excepted from CNAME uncloaking. */
  exceptsUncloaking(req: NetRequest): boolean {
    if (!req.initiatorHost) return false;
    const site = prepareRequest({ url: `https://${req.initiatorHost}/`, type: 'other' });
    return !!site && this.noUncloak.find(site).length > 0;
  }
}

/** What exceptions leave of the filters found for a request. */
function kept<T extends Modifier>(found: readonly T[]): T[] {
  const off = found.filter((f) => f.except);
  if (off.some((f) => !f.value)) return [];
  return found.filter((f) => !f.except && !off.some((o) => o.value === f.value));
}

class Lookup<T extends { condition: NetCondition }> {
  private readonly index: RuleIndex;
  constructor(private readonly filters: T[]) {
    this.index = new RuleIndex('', filters.map(({ condition }, id) => ({ id, action: { type: 'block' }, condition })));
  }
  /** In the order of the lists. */
  find(req: NetRequest): T[] {
    if (!this.filters.length) return [];
    return this.index
      .matches(req)
      .map((e) => e.rule.id)
      .sort((a, b) => a - b)
      .map((id) => this.filters[id]!);
  }
}
