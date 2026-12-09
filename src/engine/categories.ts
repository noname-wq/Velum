export type Category = 'ads' | 'trackers' | 'annoyances' | 'other';

/**
 * Maps a matched DNR rule back to a user-facing category.
 *
 * Static rulesets are named `<category>-<source>` once Phase 1 compiles real
 * filter lists (e.g. `ads-easylist`, `trackers-easyprivacy`). The hand-made
 * `velum-starter` ruleset uses rule id 1 for ads and 2 for trackers.
 */
export function categorize(rulesetId: string, ruleId: number): Category {
  if (rulesetId === 'velum-starter') return ruleId === 2 ? 'trackers' : 'ads';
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

export function tally(matches: { rulesetId: string; ruleId: number }[]): MatchCounts {
  const out = emptyCounts();
  for (const m of matches) {
    out[categorize(m.rulesetId, m.ruleId)] += 1;
    out.total += 1;
  }
  return out;
}
