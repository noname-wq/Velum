/**
 * Command palette search: ranks items against what the user typed and
 * reports which characters of each title matched, for highlighting.
 *
 * Every whitespace-separated term must match the title or a keyword. A term
 * scores best at the start of the title, then at the start of a word, then
 * anywhere inside the title; keywords score below the title, and the term's
 * letters taken from word starts and the runs after them (`dpl` → “Default
 * protection level”) score lowest. Matching ignores case and accents.
 */

export interface Searchable {
  title: string;
  /** Other words the item answers to (synonyms, the setting it changes). */
  keywords?: readonly string[];
  /** Added to the score, to rank, say, pages above list names on a tie. */
  boost?: number;
}

/** Half-open `[start, end)` ranges of the title that matched. */
export type Ranges = [number, number][];

export interface Match {
  score: number;
  ranges: Ranges;
}

export interface Ranked<T> {
  item: T;
  match: Match;
}

const MARKS = /\p{M}/gu;

/** One lower-case, accent-free character per character of `s`, so indices line up. */
export function fold(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charAt(i);
    const f = c.normalize('NFD').replace(MARKS, '').toLowerCase();
    out += f.length === 1 ? f : (c.toLowerCase()[0] ?? c);
  }
  return out;
}

const isWordChar = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

/** Whether a word starts at `i`: after a separator, or a capital after a lower-case letter. */
function wordStart(original: string, folded: string, i: number): boolean {
  if (i === 0) return true;
  if (!isWordChar(folded[i - 1])) return true;
  const c = original.charAt(i);
  const prev = original.charAt(i - 1);
  return c !== c.toLowerCase() && prev === prev.toLowerCase() && isWordChar(prev);
}

interface TermMatch {
  score: number;
  indices: number[];
}

const span = (from: number, length: number) => Array.from({ length }, (_, k) => from + k);

function matchTitle(term: string, original: string, folded: string): TermMatch | null {
  // Whole-term matches: prefer the title start, then word starts, then anywhere.
  let best: TermMatch | null = null;
  for (let i = folded.indexOf(term); i !== -1; i = folded.indexOf(term, i + 1)) {
    const score = i === 0 ? 100 : wordStart(original, folded, i) ? 80 : 50;
    if (!best || score > best.score) best = { score, indices: span(i, term.length) };
    if (score >= 80) break;
  }
  if (best) return best;
  if (term.length < 2) return null;

  // Word starts and runs (`dpl` → “Default protection level”, `defprot`):
  // each letter follows the previous one or starts a word. Scattered letters
  // inside words would match almost anything.
  const indices: number[] = [];
  let from = 0;
  let runs = 0;
  for (const ch of term) {
    let at = -1;
    if (indices.length && folded[from] === ch) at = from;
    else {
      for (let i = folded.indexOf(ch, from); i !== -1; i = folded.indexOf(ch, i + 1)) {
        if (wordStart(original, folded, i)) {
          at = i;
          break;
        }
      }
      runs++;
    }
    if (at === -1) return null;
    indices.push(at);
    from = at + 1;
  }
  return { score: Math.max(1, 34 - 4 * runs), indices };
}

function matchKeywords(term: string, keywords: readonly string[]): number {
  let best = 0;
  for (const k of keywords) {
    const folded = fold(k);
    const i = folded.indexOf(term);
    if (i === -1) continue;
    best = Math.max(best, i === 0 || !isWordChar(folded[i - 1]) ? 45 : 30);
  }
  return best;
}

/** Turns matched indices into sorted, merged ranges. */
export function toRanges(indices: Iterable<number>): Ranges {
  const sorted = [...new Set(indices)].sort((a, b) => a - b);
  const out: Ranges = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && last[1] === i) last[1] = i + 1;
    else out.push([i, i + 1]);
  }
  return out;
}

/** Splits a query into folded terms. */
export const terms = (query: string): string[] => fold(query).split(/\s+/).filter(Boolean);

/** How well `item` matches the query terms, or `null` if some term does not match. */
export function matchItem(queryTerms: readonly string[], item: Searchable): Match | null {
  const folded = fold(item.title);
  let score = item.boost ?? 0;
  const indices: number[] = [];
  for (const term of queryTerms) {
    const title = matchTitle(term, item.title, folded);
    const keyword = matchKeywords(term, item.keywords ?? []);
    if (!title && !keyword) return null;
    if (title && title.score >= keyword) {
      score += title.score;
      indices.push(...title.indices);
    } else {
      score += keyword;
    }
  }
  return { score, ranges: toRanges(indices) };
}

/**
 * Items matching `query`, best first; ties keep their given order. An empty
 * query matches nothing (the palette shows its starting suggestions instead).
 */
export function rank<T extends Searchable>(items: readonly T[], query: string, limit = 50): Ranked<T>[] {
  const t = terms(query);
  if (!t.length) return [];
  const out: (Ranked<T> & { order: number })[] = [];
  items.forEach((item, order) => {
    const match = matchItem(t, item);
    if (match) out.push({ item, match, order });
  });
  return out
    .sort((a, b) => b.match.score - a.match.score || a.order - b.order)
    .slice(0, limit)
    .map(({ item, match }) => ({ item, match }));
}

/** Splits `text` into plain and matched parts for rendering. */
export function highlight(text: string, ranges: Ranges): { text: string; hit: boolean }[] {
  const out: { text: string; hit: boolean }[] = [];
  let at = 0;
  for (const [start, end] of ranges) {
    if (start > at) out.push({ text: text.slice(at, start), hit: false });
    out.push({ text: text.slice(start, end), hit: true });
    at = end;
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false });
  return out;
}

/** Whether a key press opens or closes the palette: Ctrl+K, or ⌘K on macOS. */
export const isPaletteShortcut = (e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>) =>
  (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k';
