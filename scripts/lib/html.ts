/** HTML filters (`##^`) of a list, for the Firefox build (`src/engine/html-filter-core.ts`). */
import { isSupportedHtmlFilter, type HtmlFilterData } from '../../src/engine/html-filter-core';
import { COSMETIC_RE } from '../../src/lists/syntax';
import { isSupportedProcedural, isValidSelector } from './split';

export interface HtmlFilters extends HtmlFilterData {
  /** Filters in `filters`, and ones Velum cannot apply. */
  count: number;
  skipped: number;
}

const HOST_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const ENTITY_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.\*$/;

/** Reads the HTML filters of a list whose `!#if` blocks were resolved with `FIREFOX_ENV`. */
export function collectHtmlFilters(text: string): HtmlFilters {
  const filters = new Map<string, Set<string>>();
  const except = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, host: string, selector: string) => {
    const set = map.get(host);
    if (set) set.add(selector);
    else map.set(host, new Set([selector]));
  };
  let skipped = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('!')) continue;
    const [, domainsPart = '', sep = '', body = ''] = COSMETIC_RE.exec(line) ?? [];
    if (!body.startsWith('^') || (sep !== '##' && sep !== '#@#')) continue;
    const selector = body.slice(1).trim();
    const domains = domainsPart.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
    const valid = (d: string) => HOST_RE.test(d) || ENTITY_RE.test(d);
    const positives = domains.filter(valid);
    if (sep === '#@#') {
      if (!domains.length) add(except, '', selector);
      for (const host of positives) add(except, host, selector);
      continue;
    }
    // On every site a page would wait for its last byte: only filters for named sites run.
    if (!positives.length || !isSupportedHtmlFilter(selector, { isValidSelector, isSupportedProcedural })) {
      skipped++;
      continue;
    }
    for (const host of positives) add(filters, host, selector);
    for (const d of domains) if (d.startsWith('~') && valid(d.slice(1))) add(except, d.slice(1), selector);
  }
  const record = (map: Map<string, Set<string>>) =>
    Object.fromEntries([...map].sort(([a], [b]) => (a < b ? -1 : 1)).map(([host, set]) => [host, [...set]]));
  return { filters: record(filters), except: record(except), count: [...filters.values()].reduce((n, s) => n + s.size, 0), skipped };
}
