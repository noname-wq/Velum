import { describe, expect, it } from 'vitest';
import { applyConditionals, evalCondition, resolveIncludes } from '../src/lists/preprocess';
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
    const { network, cosmetic, scriptlets, noScriptletHosts } = splitList(
      [
        '! comment',
        '||ads.com^',
        '##.ad-banner',
        'example.com,news.org##.sponsored',
        'example.com##+js(set-constant, x, 1)',
        'example.com##.x:has-text(Ad)',
        '##.y:has-text(Ad)',
        'example.com#%#window.x = 1',
        '~site.com##.negated',
        '0.0.0.0 tracker.net',
        '*.wild.com',
        '@@||safe.com^$generichide',
        '@@||nohide.com^$elemhide',
        '@@||nojs.com^$jsinject',
      ].join('\n'),
    );
    expect(network).toEqual(['||ads.com^', '||tracker.net^', '||wild.com^']);
    expect(cosmetic.generic).toEqual([]);
    expect([...cosmetic.lazyGeneric]).toEqual([['.ad-banner', new Set(['.ad-banner'])]]);
    expect([...cosmetic.specific.get('example.com')!]).toEqual(['.sponsored']);
    expect([...cosmetic.specific.get('news.org')!]).toEqual(['.sponsored']);
    expect([...cosmetic.genericHideHosts]).toEqual(['safe.com']);
    expect([...cosmetic.elemHideHosts]).toEqual(['nohide.com']);
    expect([...cosmetic.procedural.get('example.com')!]).toEqual(['.x:has-text(Ad)']);
    expect([...scriptlets.specific.get('example.com')!]).toEqual(['["ubo-set-constant","x","1"]']);
    expect([...noScriptletHosts].sort()).toEqual(['nohide.com', 'nojs.com']);
    // Generic procedural filters and raw JavaScript are not supported.
    expect(cosmetic.skipped).toMatchObject({ script: 1, procedural: 1, negatedOnly: 1 });
  });

  it('keeps supported site-specific procedural filters and honours exceptions', () => {
    const { cosmetic } = splitList(
      [
        'a.com##.post:has-text(/sponsored/i):upward(2)',
        'a.com#?#.box:-abp-contains(Ad)',
        'a.com##.x:matches-attr(y)',
        'a.com##.ad:remove()',
        'a.com##.banner:style(height: 0 !important)',
        'a.com##.bg:style(background: url(x))',
        'b.com##.gone:has-text(x)',
        'b.com#@#.gone:has-text(x)',
      ].join('\n'),
    );
    expect([...cosmetic.procedural.get('a.com')!]).toEqual([
      '.post:has-text(/sponsored/i):upward(2)',
      '.box:-abp-contains(Ad)',
      '.ad:remove()',
      '.banner:style(height: 0 !important)',
    ]);
    expect(cosmetic.procedural.has('b.com')).toBe(false);
  });

  it('applies cosmetic exceptions', () => {
    const { cosmetic } = splitList(['##.a', '##.b', 'x.com#@#.a', 'y.com##.c', 'y.com#@#.c', '#@#.b'].join('\n'));
    expect(cosmetic.generic).toEqual([]);
    expect(cosmetic.specific.has('y.com')).toBe(false);
    // `.b` is lifted everywhere; `.a` only on x.com, so it is kept and lifted there.
    expect([...cosmetic.lazyGeneric.keys()]).toEqual(['.a']);
    expect([...cosmetic.genericExceptions]).toEqual([['x.com', new Set(['.a'])]]);
  });

  it('keeps keyless generic selectors static unless lifted on a site', () => {
    const { cosmetic } = splitList(
      ['##div[id^="ad-"]', '##a[href*="ads"]', 'x.com#@#a[href*="ads"]', '###sponsor > img', '##.x, .y'].join('\n'),
    );
    expect(cosmetic.generic.sort()).toEqual(['.x, .y', 'div[id^="ad-"]']);
    expect(Object.fromEntries([...cosmetic.lazyGeneric].map(([k, v]) => [k, [...v]]))).toEqual({
      '#sponsor': ['#sponsor > img'],
      '*': ['a[href*="ads"]'],
    });
  });

  it('applies every generic selector of a cookie-notice list lazily', () => {
    const { cosmetic } = splitList(['##div[id^="cookie-"]', '##.consent'].join('\n'), { allLazy: true });
    expect(cosmetic.generic).toEqual([]);
    expect([...cosmetic.lazyGeneric.keys()].sort()).toEqual(['*', '.consent']);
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
    ]);
    expect(out).toContainEqual({ id: expect.any(Number), priority: 1, action: { type: 'block' }, condition: { requestDomains: ['a.com', 'b.com'] } });
    expect(out).toContainEqual(expect.objectContaining({ condition: { urlFilter: '||c.com^', domainType: 'thirdParty' } }));
    expect(out).toContainEqual(expect.objectContaining({ condition: { urlFilter: '||x.com/path' } }));
    expect(out.map((r) => r.id)).toEqual([1, 2, 3]);
  });

  it('merges whole IPv4 addresses, and nothing that only looks like one', () => {
    const odd = ['||1.2.3^', '||1.2.3.400^', '||01.2.3.4^', '||1.2.3.4.5^', '||1.2.3.4:80^', '||1.2.3.4'];
    const out = mergeDomainRules([block('||203.0.113.7^'), block('||evil.com^'), block('||10.0.0.255^'), ...odd.map((f) => block(f))]);
    expect(out.filter((r) => r.condition.requestDomains).map((r) => r.condition)).toEqual([
      { requestDomains: ['10.0.0.255', '203.0.113.7', 'evil.com'] },
    ]);
    expect(out.flatMap((r) => r.condition.urlFilter ?? [])).toEqual(odd);
  });
});
