/**
 * `$urlskip` filters of a list (`src/engine/url-skip-core.ts`): what they match
 * is converted like a filter that blocks pages; the steps are kept beside it.
 */
import { filterOptions } from '../../src/lists/network-options';
import { parseSteps, type SkipFilter } from '../../src/engine/url-skip-core';
import type { DnrRule } from './optimize';

export interface UrlSkip {
  source: string;
  /** The filter for the converter: the same addresses, blocked as pages. */
  page: string;
  steps: string[];
}

const nameOf = (option: string) => option.split('=', 1)[0]!.toLowerCase();
const PAGE = ['doc', 'document'];
/** Options that say which addresses match. A page is always its own first party. */
const MATCHING = new Set(['to', 'match-case']);
const FIRST_PARTY = new Set(['1p', 'first-party', '~3p', '~third-party']);

export const isUrlSkip = (filter: string): boolean =>
  /[$,]urlskip=/i.test(filter) && !!filterOptions(filter)?.options.some((o) => nameOf(o) === 'urlskip');

/** Null for exceptions, filters that apply to no page a tab opens, and steps or options Velum does not know. */
export function splitUrlSkip(filter: string): UrlSkip | null {
  const parsed = filterOptions(filter);
  if (!parsed || filter.startsWith('@@')) return null;
  const { pattern, options } = parsed;
  const steps = parseSteps(options.find((o) => nameOf(o) === 'urlskip')!.slice('urlskip='.length));
  const others = options.filter((o) => ![...PAGE, 'urlskip'].includes(nameOf(o)) && !FIRST_PARTY.has(nameOf(o)));
  if (!steps || !others.every((o) => MATCHING.has(nameOf(o)))) return null;
  return { source: filter, page: `${pattern}$${['doc', ...others].join(',')}`, steps };
}

/** The filters whose addresses the converter could express. `rules` come from their `page` forms. */
export function urlSkips(filters: readonly UrlSkip[], rules: readonly DnrRule[]): SkipFilter[] {
  return filters.flatMap(({ source, page, steps }) =>
    rules
      .filter((r) => r.source === page && r.action.type === 'block')
      .map((r) => ({ condition: { ...r.condition, resourceTypes: ['main_frame'] }, steps, source })),
  );
}
