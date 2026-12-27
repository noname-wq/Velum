/**
 * Options of network filters (`||host^$script,domain=a.com`), shared by the
 * list compiler and the compiler of the user's filters: uBlock Origin's
 * spellings the DNR converter does not know, and the identity of a filter that
 * `$badfilter` refers to.
 */

/**
 * A comma between options: not escaped, and followed by an option's name. Values
 * may hold commas of their own (`to=/^[a-z]{8,12}\.com$/`).
 */
const OPTION_COMMA = /(?<!\\),(?=~?(?:[a-z_][\w-]*|[13]p)(?:[=,]|$))/i;
const OPTION_NAME = /^~?(?:[a-z_][\w-]*|[13]p)$/i;

const nameOf = (option: string) => option.split('=', 1)[0]!.trim().toLowerCase();
const valueOf = (option: string) => (option.includes('=') ? option.slice(option.indexOf('=') + 1) : null);

/**
 * Splits a network filter into its pattern and options, at the same `$` as the
 * DNR converter: the last one that is not escaped and does not end a regular
 * expression, unless no options follow it (a value may hold one too:
 * `urlskip=/([^/]+$)/`). Null when it has no options, or none that can be read safely.
 */
export function filterOptions(filter: string): { pattern: string; options: string[] } | null {
  for (let at = filter.lastIndexOf('$'); at >= 0; at = at ? filter.lastIndexOf('$', at - 1) : -1) {
    if (filter[at + 1] === '/' || filter[at - 1] === '\\' || at === filter.length - 1) continue;
    const options = filter.slice(at + 1).trim().split(OPTION_COMMA);
    if (options.every((o) => OPTION_NAME.test(nameOf(o)))) return { pattern: filter.slice(0, at), options };
  }
  return null;
}

/**
 * The filter as the DNR converter takes it: `from=` is uBlock Origin's other
 * name for `domain=`, and `reason=` only words its own blocked page. Anything
 * else stays as written.
 */
export function converterFilter(filter: string): string {
  if (!/[$,](?:from|reason)=/i.test(filter)) return filter;
  const parsed = filterOptions(filter);
  if (!parsed) return filter;
  const options = parsed.options
    .filter((o) => nameOf(o) !== 'reason')
    .map((o) => (nameOf(o) === 'from' ? `domain=${valueOf(o)}` : o));
  return options.length ? `${parsed.pattern}$${options.join(',')}` : parsed.pattern;
}

const hasOption = (filter: string, ...names: string[]) => !!filterOptions(filter)?.options.some((o) => names.includes(nameOf(o)));

/** Whether the filter cancels another one instead of applying itself. */
export const isBadfilter = (filter: string): boolean => /[$,]badfilter\b/i.test(filter) && hasOption(filter, 'badfilter');

/** Whether a filter names sites it applies to or not (`domain=`, `from=`). */
export const hasSites = (filter: string): boolean => hasOption(filter, 'domain', 'from');

/**
 * A click tracker blocked as a page (`||adjust.com^$doc,reason=tracker`). uBlock
 * Origin asks there whether to go on; a DNR rule would leave the link the user
 * clicked at the browser's error page.
 */
export const isTrackerPage = (filter: string): boolean => /[$,]reason=tracker\b/i.test(filter) && hasOption(filter, 'doc', 'document');

// ── Identity ────────────────────────────────────────────────────────────────

/** Spellings of the same option. */
const SAME_AS: Record<string, string> = {
  'third-party': '3p',
  '~first-party': '3p',
  '~1p': '3p',
  'first-party': '1p',
  '~third-party': '1p',
  '~3p': '1p',
  xmlhttprequest: 'xhr',
  '~xmlhttprequest': '~xhr',
  stylesheet: 'css',
  '~stylesheet': '~css',
  document: 'doc',
  '~document': '~doc',
  subdocument: 'frame',
  '~subdocument': '~frame',
  beacon: 'ping',
  '~beacon': '~ping',
  generichide: 'ghide',
  elemhide: 'ehide',
  specifichide: 'shide',
  domain: 'from',
  queryprune: 'removeparam',
};
/** Options whose value is a set of alternatives. */
const SETS = new Set(['from', 'to', 'denyallow', 'method']);
/** Options that do not change what a filter does. */
const IGNORED = new Set(['badfilter', '_']);

/**
 * What a network filter is, whatever its spelling: the same for `$third-party`
 * and `$3p`, and in any order of options and domains. `$badfilter` cancels the
 * filters with the key of its own line. A `reason=` counts, as in uBlock Origin:
 * its lists replace a filter by the same one with a reason.
 */
export function filterKey(filter: string): string {
  const parsed = filterOptions(filter);
  const options = (parsed?.options ?? []).flatMap((o) => {
    const name = SAME_AS[nameOf(o)] ?? nameOf(o);
    if (IGNORED.has(name)) return [];
    const value = valueOf(o);
    if (value === null) return [name];
    return [`${name}=${SETS.has(name) ? value.toLowerCase().split('|').sort().join('|') : value}`];
  });
  const written = parsed?.pattern ?? filter;
  const exception = written.startsWith('@@') ? '@@' : '';
  let pattern = written.slice(exception.length);
  if (!/^\/.+\/$/.test(pattern)) {
    if (!options.includes('match-case')) pattern = pattern.toLowerCase();
    pattern = pattern.replace(/^\*+|\*+$/g, '');
  }
  return `${exception}${pattern}$${[...new Set(options)].sort().join(',')}`;
}
