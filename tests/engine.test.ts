import { describe, expect, it } from 'vitest';
import { categorize, tally } from '../src/engine/categories';
import { pausedHosts } from '../src/storage/settings';
import { isEnabled } from '../src/lists/state';
import { CATALOG, rulesetIdFor, suggestedLists } from '../src/lists/catalog';
import { planRulesets } from '../src/engine/rulesets';
import { excludePatterns, hostCandidates, matchesAny } from '../src/engine/host-patterns';
import type { CompiledList } from '../src/lists/compiled';

describe('categorize', () => {
  it('maps rulesets by their category prefix', () => {
    expect(categorize('ads-easylist')).toBe('ads');
    expect(categorize('trackers-easyprivacy')).toBe('trackers');
    expect(categorize('annoyances-adguard-cookies')).toBe('annoyances');
    expect(categorize('security-urlhaus')).toBe('other');
    expect(categorize('_dynamic')).toBe('other');
  });

  it('gives every catalogue list a ruleset id whose prefix is a known category', () => {
    expect(rulesetIdFor({ id: 'adguard-ukrainian', category: 'regional' })).toBe('ads-adguard-ukrainian');
    for (const l of CATALOG) expect(rulesetIdFor(l)).toMatch(/^(ads|trackers|annoyances|security)-/);
  });
});

describe('tally', () => {
  it('counts per category and total', () => {
    const c = tally([{ rulesetId: 'ads-easylist' }, { rulesetId: 'ads-easylist' }, { rulesetId: 'trackers-easyprivacy' }]);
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
  it('falls back to catalogue defaults and honours overrides', () => {
    const def = CATALOG.find((l) => l.defaultEnabled)!;
    expect(isEnabled(def.id, {})).toBe(true);
    expect(isEnabled(def.id, { [def.id]: false })).toBe(false);
    expect(isEnabled('does-not-exist', {})).toBe(false);
  });
});

describe('suggestedLists', () => {
  it('suggests regional lists for the preferred languages, most preferred first', () => {
    expect(suggestedLists(['uk-UA', 'de', 'en-US'])).toEqual(['adguard-ukrainian', 'adguard-german']);
    expect(suggestedLists(['pt-BR', 'es-419', 'pt'])).toEqual(['adguard-spanish-portuguese']);
    expect(suggestedLists(['ZH_tw'])).toEqual(['adguard-chinese']);
  });

  it('suggests nothing for languages the international lists cover', () => {
    expect(suggestedLists(['en-GB', 'en'])).toEqual([]);
    expect(suggestedLists([])).toEqual([]);
  });

  it('gives every regional list a language and only regional lists languages', () => {
    for (const l of CATALOG) expect(!!l.languages?.length).toBe(l.category === 'regional');
  });
});

describe('planRulesets', () => {
  const list = (id: string, networkRules: number) => ({ id, rulesetId: `ads-${id}`, networkRules }) as CompiledList;

  it('admits lists in order until the budget runs out, skipping ones that do not fit', () => {
    const plan = planRulesets([list('a', 100), list('b', 500), list('c', 50)], 200);
    expect(plan.enable).toEqual(['ads-a', 'ads-c']);
    expect(plan.overBudget).toEqual(['b']);
  });
});

describe('cosmetic host matching', () => {
  it('expands parent domains and entity forms', () => {
    const c = hostCandidates('www.news.example.co.uk');
    expect(c).toContain('www.news.example.co.uk');
    expect(c).toContain('example.co.uk');
    expect(c).toContain('example.*');
    expect(c).not.toContain('uk');
  });

  it('matches subdomains of a listed host', () => {
    expect(matchesAny('m.example.com', new Set(['example.com']))).toBe(true);
    expect(matchesAny('example.org', new Set(['example.com']))).toBe(false);
  });

  it('builds exclude patterns only for valid hosts', () => {
    expect(excludePatterns(['example.com', 'google.*', 'bad host'])).toEqual(['*://example.com/*', '*://*.example.com/*']);
  });
});
