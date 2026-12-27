/**
 * `$badfilter` across lists: `||host^$badfilter` in one list cancels `||host^`
 * in every other, as in uBlock Origin, where all lists form one engine. Lists
 * compile one by one here, so cancelled filters are taken out of their texts
 * first. “uBlock filters – Unbreak” relies on it for filters of EasyList and
 * EasyPrivacy that break sites.
 */
import { filterKey, hasSites, isBadfilter } from '../../src/lists/network-options';
import { COSMETIC_RE, HOSTS_RE, PLAIN_HOST_RE } from '../../src/lists/syntax';

/** The network filter a line of a list stands for; null for comments and cosmetic filters. */
function networkFilter(raw: string): string | null {
  const line = raw.trim();
  if (!line || line.startsWith('!') || line.startsWith('[') || line.startsWith('#') || COSMETIC_RE.test(line)) return null;
  const host = HOSTS_RE.exec(line)?.[1] ?? (PLAIN_HOST_RE.test(line) ? line : null);
  return host ? `||${host}^` : line;
}

/** Keys (`filterKey`) of the filters a list cancels. */
export function cancelledBy(text: string): Set<string> {
  const keys = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    if (!line.includes('badfilter')) continue;
    const filter = networkFilter(line);
    if (filter && isBadfilter(filter)) keys.add(filterKey(filter));
  }
  return keys;
}

/**
 * A list without the filters whose keys are in `cancelled`, and without its own
 * `$badfilter` lines. Those that name sites stay for the converter, which takes
 * single sites out of a filter (AdGuard's lists use this).
 */
export function withoutCancelled(text: string, cancelled: ReadonlySet<string>): { text: string; removed: number } {
  if (!cancelled.size) return { text, removed: 0 };
  let removed = 0;
  const kept = text.split(/\r?\n/).filter((line) => {
    const filter = networkFilter(line);
    if (!filter) return true;
    if (isBadfilter(filter)) return hasSites(filter);
    if (!cancelled.has(filterKey(filter))) return true;
    removed++;
    return false;
  });
  return { text: kept.join('\n'), removed };
}
