export type Category = 'ads' | 'trackers' | 'annoyances' | 'other';

/**
 * Maps a matched DNR rule back to a user-facing category.
 *
 * Static rulesets are named `<category>-<listId>` by the list compiler
 * (e.g. `ads-easylist`, `trackers-easyprivacy`, `annoyances-adguard-cookies`).
 * Anything else (security lists, dynamic rules) counts as `other`.
 */
export function categorize(rulesetId: string): Category {
  const prefix = rulesetId.split('-', 1)[0];
  if (prefix === 'ads' || prefix === 'trackers' || prefix === 'annoyances') return prefix;
  return 'other';
}

export interface MatchCounts {
  total: number;
  ads: number;
  trackers: number;
  annoyances: number;
  other: number;
}

export function emptyCounts(): MatchCounts {
  return { total: 0, ads: 0, trackers: 0, annoyances: 0, other: 0 };
}

export function tally(matches: { rulesetId: string }[]): MatchCounts {
  const out = emptyCounts();
  for (const m of matches) {
    out[categorize(m.rulesetId)] += 1;
    out.total += 1;
  }
  return out;
}
