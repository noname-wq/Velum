import { describe, expect, it } from 'vitest';
import { applyConditionals, evalCondition, resolveIncludes } from '../scripts/lib/preprocess';
import { isValidSelector, splitList, toHidingCss } from '../scripts/lib/split';
import { mergeDomainRules, type DnrRule } from '../scripts/lib/optimize';

const ENV = new Set(['env_chromium', 'env_mv3']);

describe('preprocess', () => {
  it('evaluates !#if expressions', () => {
    expect(evalCondition('env_chromium', ENV)).toBe(true);
    expect(evalCondition('!env_mv3', ENV)).toBe(false);
    expect(evalCondition('env_firefox || env_chromium', ENV)).toBe(true);
    expect(evalCondition('env_chromium && !(env_mv3 || env_safari)', ENV)).toBe(false);
  });

  it('keeps only active branches, including nested blocks and !#else', () => {
    const text = ['a', '!#if env_firefox', 'b', '!#else', 'c', '!#if env_mv3', 'd', '!#endif', '!#endif', 'e'].join('\n');
    expect(applyConditionals(text, ENV).split('\n')).toEqual(['a', 'c', 'd', 'e']);
  });

  it('inlines same-origin includes only', async () => {
    const files: Record<string, string> = { 'https://x.org/lists/part.txt': '||part.com^' };
    const out = await resolveIncludes(
      'top\n!#include part.txt\n!#include https://evil.com/x.txt',
      'https://x.org/lists/main.txt',
      async (u) => files[u] ?? '',
    );
    expect(out.split('\n')).toEqual(['top', '||part.com^']);
  });
});

describe('splitList', () => {
  it('separates network, generic and site-specific filters', () => {
    const { network, cosmetic } = splitList(
      [
        '! comment',
        '||ads.com^',
        '##.ad-banner',
        'example.com,news.org##.sponsored',
        'example.com##+js(set-constant, x, 1)',
        'example.com##.x:has-text(Ad)',
        '~site.com##.negated',
        '0.0.0.0 tracker.net',
        '*.wild.com',
        '@@||safe.com^$generichide',
        '@@||nohide.com^$elemhide',
      ].join('\n'),
    );
    expect(network).toEqual(['||ads.com^', '||tracker.net^', '||wild.com^']);
    expect(cosmetic.generic).toEqual(['.ad-banner']);
    expect([...cosmetic.specific.get('example.com')!]).toEqual(['.sponsored']);
    expect([...cosmetic.specific.get('news.org')!]).toEqual(['.sponsored']);
    expect([...cosmetic.genericHideHosts]).toEqual(['safe.com']);
    expect([...cosmetic.elemHideHosts]).toEqual(['nohide.com']);
    expect(cosmetic.skipped).toMatchObject({ scriptlet: 1, procedural: 1, negatedOnly: 1 });
  });

  it('applies cosmetic exceptions', () => {
    const { cosmetic } = splitList(['##.a', '##.b', 'x.com#@#.a', 'y.com##.c', 'y.com#@#.c', '#@#.b'].join('\n'));
    expect(cosmetic.generic).toEqual([]);
    expect(cosmetic.specific.has('y.com')).toBe(false);
  });

  it('rejects selectors browsers cannot parse', () => {
    expect(isValidSelector('div[id^="ad-"] > .x:not(.y)')).toBe(true);
    expect(isValidSelector('a[href*="http://ads"]')).toBe(true);
    expect(isValidSelector('.x:-abp-contains(Ad)')).toBe(false);
    expect(isValidSelector('.x:matches-css(color: red)')).toBe(false);
    expect(isValidSelector('.x:made-up-pseudo')).toBe(false);
    expect(isValidSelector('div[')).toBe(false);
  });

  it('groups selectors into hiding rules', () => {
    expect(toHidingCss(['.a', '.b', '.c'], 2)).toBe('.a,\n.b\n{display:none!important}\n.c\n{display:none!important}');
  });
});

describe('mergeDomainRules', () => {
  const block = (urlFilter: string, extra: Partial<DnrRule['condition']> = {}): DnrRule => ({
    id: 0,
    priority: 1,
    action: { type: 'block' },
    condition: { urlFilter, ...extra },
  });

  it('merges plain host blocks with identical options into requestDomains', () => {
    const out = mergeDomainRules([
      block('||b.com^'),
      block('||a.com^'),
      block('||c.com^', { domainType: 'thirdParty' }),
      block('||x.com/path'),
      block('||1.2.3.4^'),
    ]);
    expect(out).toContainEqual({ id: expect.any(Number), priority: 1, action: { type: 'block' }, condition: { requestDomains: ['a.com', 'b.com'] } });
    expect(out).toContainEqual(expect.objectContaining({ condition: { urlFilter: '||c.com^', domainType: 'thirdParty' } }));
    expect(out).toContainEqual(expect.objectContaining({ condition: { urlFilter: '||x.com/path' } }));
    expect(out).toContainEqual(expect.objectContaining({ condition: { urlFilter: '||1.2.3.4^' } }));
    expect(out.map((r) => r.id)).toEqual([1, 2, 3, 4]);
  });
});
