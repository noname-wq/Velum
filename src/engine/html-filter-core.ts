/**
 * HTML filters (`example.com##^script:has-text(adblock)`), Firefox only: elements
 * are taken out of a page's HTML before the browser reads it, which no Chromium
 * API can do. The pure parts; `html-filter.ts` applies them to responses.
 *
 * The page is not parsed and written out again, which would change markup the
 * filters do not mean. Instead `scanTags` finds the tags in the original bytes, a
 * copy with every start tag numbered is parsed only to run the selectors, and the
 * matched elements are cut out of the original by their position. All other bytes,
 * the encoding included, stay as the server sent them. Should the scan and the
 * browser's parser ever disagree, an element loses its number and simply stays.
 *
 * `##^responseheader(name)` removes a response header of the document instead.
 */
import { compileSelector, parseProcedural, splitSelectorList, type ProceduralSelector } from './procedural';
import type { SelectorChecks } from './selectors';

/** `html/<rulesetId>.json`: selectors as written after `##^`, by host (or `entity.*`). */
export interface HtmlFilterData {
  filters: Record<string, string[]>;
  /** `example.com#@#^…`; the key `''` lifts a selector everywhere. */
  except: Record<string, string[]>;
}

/** Headers uBlock Origin lets filters remove. */
const REMOVABLE_HEADERS = new Set(['location', 'refresh', 'report-to', 'set-cookie']);
const HEADER_FILTER = /^responseheader\(\s*([\w-]+)\s*\)$/i;

/** The header a filter removes; null when it is an element filter. */
export const headerOf = (selector: string): string | null => HEADER_FILTER.exec(selector)?.[1]?.toLowerCase() ?? null;

/** The page is not laid out when the filters run, and they can only remove. */
const runsOnMarkup = (sel: ProceduralSelector): boolean =>
  sel.action.type === 'hide' &&
  sel.tasks.every((t) => t.op !== 'matches-css' && (!('inner' in t) || t.inner.every(runsOnMarkup)));

/** Whether Velum can apply an HTML filter (the text after `##^`). */
export function isSupportedHtmlFilter(selector: string, checks: SelectorChecks): boolean {
  if (/^responseheader\(/i.test(selector)) return REMOVABLE_HEADERS.has(headerOf(selector) ?? '');
  return (
    selector !== '' &&
    checks.isSupportedProcedural(selector) &&
    splitSelectorList(selector).every((part) => {
      const parsed = parseProcedural(part);
      return parsed === false || (!!parsed && runsOnMarkup(parsed));
    })
  );
}

/** Elements of a parsed page an HTML filter matches. */
export function matchHtmlFilter(selector: string, doc: Document): Element[] {
  const out = new Set<Element>();
  for (const part of splitSelectorList(selector)) {
    const parsed = parseProcedural(part);
    for (const el of parsed ? compileSelector(parsed)(doc) : doc.querySelectorAll(part)) out.add(el);
  }
  return [...out];
}

// ── Finding tags ────────────────────────────────────────────────────────────

/** Elements whose content is text up to their end tag. */
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes']);
/** Elements without content or end tag. */
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
/** Elements whose end tag may be left out, so their end cannot be told from the tags alone. */
const OPEN_ENDED = new Set([
  'html', 'head', 'body', 'p', 'li', 'dt', 'dd', 'rt', 'rp', 'option', 'optgroup',
  'colgroup', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th',
]);

export interface Tag {
  name: string;
  /** Positions of `<`, of the end of the name, and after `>`. */
  start: number;
  nameEnd: number;
  end: number;
  close: boolean;
  selfClosing: boolean;
  /** Raw-text elements: the position after their end tag. */
  elementEnd?: number;
}

const isSpace = (c: string | undefined) => c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === '\f';

/** The position after the `>` that ends a tag whose name ends at `i`; -1 when the page ends first. */
function tagEnd(s: string, i: number): number {
  while (i < s.length) {
    while (isSpace(s[i]) || s[i] === '/') i++;
    if (s[i] === '>') return i + 1;
    // An attribute name (a leading `=` belongs to it).
    i++;
    while (i < s.length && !isSpace(s[i]) && s[i] !== '/' && s[i] !== '>' && s[i] !== '=') i++;
    while (isSpace(s[i])) i++;
    if (s[i] !== '=') continue;
    i++;
    while (isSpace(s[i])) i++;
    const quote = s[i];
    if (quote === '"' || quote === "'") {
      i = s.indexOf(quote, i + 1) + 1;
      if (i === 0) return -1;
    } else while (i < s.length && !isSpace(s[i]) && s[i] !== '>') i++;
  }
  return -1;
}

/** The position after a comment whose text starts at `i`. */
function commentEnd(s: string, i: number): number {
  if (s[i] === '>') return i + 1;
  if (s.startsWith('->', i)) return i + 2;
  const end = /--!?>/g;
  end.lastIndex = i;
  return end.exec(s) ? end.lastIndex : s.length;
}

/** The position after the end tag of a raw-text element whose content starts at `i`. */
function rawTextEnd(s: string, i: number, name: string): number {
  const after = (nameEnd: number) => {
    const end = tagEnd(s, nameEnd);
    return end < 0 ? s.length : end;
  };
  if (name !== 'script') {
    const close = new RegExp(`</${name}(?=[\\s/>])`, 'gi');
    close.lastIndex = i;
    return close.exec(s) ? after(close.lastIndex) : s.length;
  }
  // `<!-- <script> … </script> -->` inside a script does not end it.
  const step = /<!--|-->|<\/script(?=[\s/>])|<script(?=[\s/>])/gi;
  step.lastIndex = i;
  let depth: 'plain' | 'comment' | 'nested' = 'plain';
  for (let m = step.exec(s); m; m = step.exec(s)) {
    const token = m[0].toLowerCase();
    if (token === '<!--') {
      // `<!-->` and `<!--->` close at once.
      if (depth === 'plain' && !/^-{0,1}>/.test(s.slice(step.lastIndex, step.lastIndex + 2))) depth = 'comment';
    } else if (token === '-->') depth = 'plain';
    else if (token === '<script') depth = depth === 'comment' ? 'nested' : depth;
    else if (depth === 'nested') depth = 'comment';
    else return after(step.lastIndex);
  }
  return s.length;
}

/** The tags of a page, in order. `s` holds one character per byte. */
export function scanTags(s: string): Tag[] {
  const out: Tag[] = [];
  const nameAt = /[^\s/>]+/y;
  let i = s.indexOf('<');
  while (i >= 0 && i < s.length) {
    const start = i;
    const close = s[i + 1] === '/';
    const at = i + (close ? 2 : 1);
    if (!/[a-z]/i.test(s[at] ?? '')) {
      if (s.startsWith('<!--', i)) i = commentEnd(s, i + 4);
      else if (s[i + 1] === '!' || s[i + 1] === '?' || close) i = s.indexOf('>', i + 1) + 1 || s.length;
      else i++;
      i = s.indexOf('<', i);
      continue;
    }
    nameAt.lastIndex = at;
    const name = nameAt.exec(s)![0].toLowerCase();
    const nameEnd = nameAt.lastIndex;
    const end = tagEnd(s, nameEnd);
    if (end < 0) break;
    const tag: Tag = { name, start, nameEnd, end, close, selfClosing: s[end - 2] === '/' };
    out.push(tag);
    if (!close && name === 'plaintext') break;
    if (!close && RAW_TEXT.has(name)) tag.elementEnd = rawTextEnd(s, end, name);
    i = s.indexOf('<', tag.elementEnd ?? end);
  }
  return out;
}

/** Where the element of the start tag `tags[n]` lies, or null when its end is uncertain. */
export function elementRange(tags: readonly Tag[], n: number): [number, number] | null {
  const tag = tags[n];
  if (!tag || tag.close) return null;
  if (tag.elementEnd !== undefined) return [tag.start, tag.elementEnd];
  if (VOID.has(tag.name)) return [tag.start, tag.end];
  if (OPEN_ENDED.has(tag.name) || tag.selfClosing) return null;
  let depth = 1;
  for (let i = n + 1; i < tags.length; i++) {
    const t = tags[i]!;
    if (t.name !== tag.name) continue;
    depth += t.close ? -1 : 1;
    if (depth === 0) return [tag.start, t.end];
  }
  return null;
}

// ── Numbering and cutting ───────────────────────────────────────────────────

/** Holds a start tag's index in the copy that is parsed. First in its tag, so it wins over one of the page. */
export const TAG_MARK = 'data-velum-at';

const ascii = new TextEncoder();
/** One character per byte: tags are ASCII in every encoding `pageCharset` accepts. */
const byteString = (bytes: Uint8Array) => new TextDecoder('windows-1252').decode(bytes);

export function joinBytes(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The page with every start tag numbered. */
export function numberTags(page: Uint8Array, tags: readonly Tag[]): Uint8Array {
  const parts: Uint8Array[] = [];
  let from = 0;
  for (const [n, tag] of tags.entries()) {
    if (tag.close) continue;
    parts.push(page.subarray(from, tag.nameEnd), ascii.encode(` ${TAG_MARK}="${n}"`));
    from = tag.nameEnd;
  }
  parts.push(page.subarray(from));
  return joinBytes(parts);
}

/** The page without `ranges`, which may overlap. */
export function cutRanges(page: Uint8Array, ranges: readonly [number, number][]): Uint8Array {
  const parts: Uint8Array[] = [];
  let from = 0;
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    if (start > from) parts.push(page.subarray(from, start));
    from = Math.max(from, end);
  }
  parts.push(page.subarray(from));
  return joinBytes(parts);
}

/** In these encodings a byte that looks like `<` may be part of another character. */
const NOT_ASCII = /^(?:utf-16|iso-2022|replacement|x-user-defined)/;

/** The encoding to read a page in, the way browsers find it; null when its tags cannot be found by bytes. */
export function pageCharset(contentType: string, page: Uint8Array): string | null {
  if (page[0] === 0xef && page[1] === 0xbb && page[2] === 0xbf) return 'utf-8';
  if ((page[0] === 0xfe && page[1] === 0xff) || (page[0] === 0xff && page[1] === 0xfe)) return null;
  const header = /;\s*charset\s*=\s*["']?([^\s"';]+)/i.exec(contentType)?.[1];
  const meta = header ? undefined : /<meta\s[^>]*?charset\s*=\s*["']?([\w:-]+)/i.exec(byteString(page.subarray(0, 1024)))?.[1];
  for (const label of [header, meta]) {
    if (!label) continue;
    try {
      const name = new TextDecoder(label).encoding;
      // A page that says it is UTF-16 in its own ASCII text is read as UTF-8.
      if (label === meta && name.startsWith('utf-16')) return 'utf-8';
      return NOT_ASCII.test(name) ? null : name;
    } catch {
      /* unknown name: as if none were given */
    }
  }
  return 'windows-1252';
}

export interface HtmlCut {
  page: Uint8Array;
  /** Elements removed per filter, in the order given. */
  counts: number[];
}

/** Takes the elements `selectors` match out of a page; null when there is nothing to take out. */
export function cutElements(
  page: Uint8Array,
  contentType: string,
  selectors: readonly string[],
  parse: (html: string) => Document,
): HtmlCut | null {
  const charset = pageCharset(contentType, page);
  if (!charset) return null;
  const tags = scanTags(byteString(page));
  const doc = parse(new TextDecoder(charset).decode(numberTags(page, tags)));
  const cut = new Map<number, [number, number]>();
  const counts = selectors.map((selector) => {
    let n = 0;
    for (const el of matchHtmlFilter(selector, doc)) {
      const at = Number(el.getAttribute(TAG_MARK) ?? -1);
      if (cut.has(at) || tags[at]?.name !== el.localName.toLowerCase()) continue;
      const range = elementRange(tags, at);
      if (!range) continue;
      cut.set(at, range);
      n++;
    }
    return n;
  });
  return cut.size ? { page: cutRanges(page, [...cut.values()]), counts } : null;
}
