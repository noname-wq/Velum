import { describe, expect, it } from 'vitest';
import { categorize, tally } from '../src/engine/categories';
import { pausedHosts } from '../src/storage/settings';
import { isEnabled } from '../src/lists/state';
import { CATALOG } from '../src/lists/catalog';

describe('categorize', () => {
  it('maps the starter ruleset by rule id', () => {
    expect(categorize('velum-starter', 1)).toBe('ads');
    expect(categorize('velum-starter', 2)).toBe('trackers');
  });
  it('maps compiled rulesets by prefix', () => {
    expect(categorize('ads-easylist', 42)).toBe('ads');
    expect(categorize('trackers-easyprivacy', 7)).toBe('trackers');
    expect(categorize('annoyances-adguard-cookies', 1)).toBe('annoyances');
    expect(categorize('_dynamic', 1000)).toBe('other');
  });
});

describe('tally', () => {
  it('counts per category and total', () => {
    const c = tally([
      { rulesetId: 'velum-starter', ruleId: 1 },
      { rulesetId: 'velum-starter', ruleId: 1 },
      { rulesetId: 'velum-starter', ruleId: 2 },
    ]);
    expect(c).toEqual({ total: 3, ads: 2, trackers: 1, annoyances: 0, other: 0 });
  });
});

describe('pausedHosts', () => {
  it('returns only paused sites, sorted', () => {
    expect(
      pausedHosts({
        'b.com': { enabled: false },
        'a.com': { enabled: false },
        'c.com': { enabled: true, profile: 'strict' },
      }),
    ).toEqual(['a.com', 'b.com']);
  });
});

describe('list state', () => {
  it('falls back to catalog defaults and honours overrides', () => {
    const def = CATALOG.find((l) => l.defaultEnabled)!;
    expect(isEnabled(def.id, {})).toBe(true);
    expect(isEnabled(def.id, { [def.id]: false })).toBe(false);
    expect(isEnabled('does-not-exist', {})).toBe(false);
  });
});
