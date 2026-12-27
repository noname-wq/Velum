import { describe, expect, it } from 'vitest';
import { KEEP_AT_MOST, releasesToServe, type Release } from '../scripts/publish-updates';

const DAY = 86_400_000;
const NOW = Date.parse('2027-06-01T00:00:00Z');
const release = (tagName: string, daysAgo: number, extra: Partial<Release> = {}): Release => ({
  tagName,
  publishedAt: new Date(NOW - daysAgo * DAY).toISOString(),
  isDraft: false,
  isPrerelease: false,
  ...extra,
});

describe('releases that get filter updates', () => {
  it('are those people may still have: replaced less than sixty days ago', () => {
    const releases = [release('v5', 1), release('v4', 20), release('v3', 50), release('v2', 100), release('v1', 200)];
    // v2 came out long ago but was the latest until fifty days ago; v1 was replaced a hundred days ago.
    expect(releasesToServe(releases, NOW)).toEqual(['v5', 'v4', 'v3', 'v2']);
  });

  it('are at least the last three, in order of publication', () => {
    expect(releasesToServe([release('v1', 900), release('v3', 300), release('v2', 600), release('v0', 990)], NOW)).toEqual(['v3', 'v2', 'v1']);
  });

  it('leave out drafts and previews, and stay bounded', () => {
    const many = Array.from({ length: 30 }, (_, i) => release(`v${i}`, i));
    expect(releasesToServe([release('draft', 0, { isDraft: true }), release('beta', 0, { isPrerelease: true }), ...many], NOW)).toEqual(
      many.slice(0, KEEP_AT_MOST).map((r) => r.tagName),
    );
  });
});
