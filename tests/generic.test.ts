import { describe, expect, it } from 'vitest';
import { ANY_KEY, genericKey, lazySelectors, type LazyGeneric } from '../src/engine/generic';
import { hostCandidates } from '../src/engine/host-patterns';

describe('genericKey', () => {
  it('files a selector under the class or id it starts with', () => {
    expect(genericKey('.ad-banner')).toBe('.ad-banner');
    expect(genericKey('#sponsor > img')).toBe('#sponsor');
    expect(genericKey('.ad.wide:not(.keep)')).toBe('.ad');
    expect(genericKey('#top-ad[data-x]')).toBe('#top-ad');
    expect(genericKey('.ad ~ div')).toBe('.ad');
    expect(genericKey('.ad:has(> iframe)')).toBe('.ad');
  });

  it('gives no key when the selector does not start with one', () => {
    expect(genericKey('div.ad')).toBeNull();
    expect(genericKey('[class^="ad-"]')).toBeNull();
    expect(genericKey('.a, .b')).toBeNull();
    expect(genericKey('.ad\\:x')).toBeNull();
    expect(genericKey('#1ad')).toBeNull();
  });
});

describe('lazySelectors', () => {
  const data: LazyGeneric = {
    keyed: { '.ad': ['.ad', '.ad > img'], '#sponsor': ['#sponsor'], [ANY_KEY]: ['a[href*="ads"]'] },
    except: { 'news.com': ['.ad'], 'shop.*': ['a[href*="ads"]'] },
  };

  it('returns the selectors filed under the keys a page uses', () => {
    expect(lazySelectors(data, ['.ad', '.other'], hostCandidates('example.org'))).toEqual(['.ad', '.ad > img']);
    expect(lazySelectors(data, ['#sponsor', ANY_KEY], hostCandidates('example.org'))).toEqual(['#sponsor', 'a[href*="ads"]']);
  });

  it('leaves out selectors lifted for the site, its parents and entity', () => {
    expect(lazySelectors(data, ['.ad'], hostCandidates('www.news.com'))).toEqual(['.ad > img']);
    expect(lazySelectors(data, [ANY_KEY], hostCandidates('shop.co.uk'))).toEqual([]);
  });
});
