import { describe, expect, it } from 'vitest';
import {
  cssIdent,
  defaultCandidate,
  hidingCss,
  isSafeSelector,
  isStableToken,
  rankCandidates,
  selectorCandidates,
  type ElementInfo,
} from '../src/engine/zapper-core';
import { hasUserHiding, isDefaultSite, userHidingFor } from '../src/storage/settings';

const el = (tag: string, extra: Partial<ElementInfo> = {}): ElementInfo => ({ tag, classes: [], nth: 1, ofType: 1, ...extra });

describe('element zapper', () => {
  it('escapes class names and ids like CSS.escape', () => {
    expect(cssIdent('ad-box_1')).toBe('ad-box_1');
    expect(cssIdent('md:flex')).toBe('md\\:flex');
    expect(cssIdent('1col')).toBe('\\31 col');
    expect(cssIdent('-2x')).toBe('-\\32 x');
    expect(cssIdent('-')).toBe('\\-');
    expect(cssIdent('w-1/2')).toBe('w-1\\/2');
    expect(cssIdent('реклама')).toBe('реклама');
  });

  it('skips generated class names and ids', () => {
    for (const c of ['ad-banner', 'sidebar', 'ad300x250', 'col-12', 'promo_box']) expect(isStableToken(c, 'class')).toBe(true);
    for (const c of ['css-1q2w3e', 'sc-bdVaJa', 'Button_root__a1B2c', 'x9f3k2a7', 'a'.repeat(49)]) {
      expect(isStableToken(c, 'class')).toBe(false);
    }
    expect(isStableToken('main', 'id')).toBe(true);
    expect(isStableToken(':r1:', 'id')).toBe(false);
    expect(isStableToken('post-1234567', 'id')).toBe(false);
  });

  it('builds selectors from broad to precise for the chosen element', () => {
    const chain = [
      el('div', { classes: ['ad', 'css-1q2w3e', 'sticky'], nth: 2, ofType: 3 }),
      el('aside', { classes: ['sidebar'] }),
      el('main', { id: 'content' }),
      el('body'),
    ];
    expect(selectorCandidates(chain)).toEqual([
      'div.ad',
      'div.sticky',
      'div.ad.sticky',
      'aside.sidebar > div.ad.sticky',
      '#content > aside.sidebar > div.ad.sticky:nth-of-type(2)',
    ]);
    // No ids or classes anywhere: a structural path from body.
    expect(selectorCandidates([el('span', { nth: 3, ofType: 4 }), el('p'), el('body')])).toEqual([
      'body > p > span:nth-of-type(3)',
    ]);
    expect(selectorCandidates([el('iframe', { id: 'google_ads_frame' }), el('body')])).toContain('#google_ads_frame');
    expect(selectorCandidates([])).toEqual([]);
  });

  it('ranks candidates by match count and picks the broadest unique one', () => {
    const ranked = rankCandidates([
      { selector: 'div.ad', count: 6 },
      { selector: 'div.ad.sticky', count: 1 },
      { selector: '#content > div.ad.sticky', count: 1 },
      { selector: 'div.sticky', count: 2 },
      { selector: 'div.missing', count: 0 },
    ]);
    expect(ranked.map((c) => c.selector)).toEqual(['div.ad', 'div.sticky', 'div.ad.sticky']);
    expect(defaultCandidate(ranked)).toBe(2);
    expect(defaultCandidate(rankCandidates([{ selector: 'li', count: 4 }, { selector: 'ul > li', count: 2 }]))).toBe(1);
  });

  it('accepts only selectors that stay inside their rule', () => {
    expect(isSafeSelector('div.ad > a[href*="promo"]')).toBe(true);
    for (const bad of ['', '  ', 'a{color:red}', 'a} body{display:none', 'a /* x */', '@import url(x)', 'a;b', 42, null, 'a'.repeat(501)]) {
      expect(isSafeSelector(bad)).toBe(false);
    }
    expect(hidingCss(['.a', '#b'])).toBe('.a{display:none!important}\n#b{display:none!important}');
  });

  it('keeps hiding rules per site and drops paused sites', () => {
    expect(isDefaultSite({ enabled: true, hide: ['.ad'] })).toBe(false);
    expect(hasUserHiding({ enabled: true, hide: [] })).toBe(false);
    const sites = { 'a.com': { enabled: true, hide: ['.ad'] }, 'b.com': { enabled: false, hide: ['.x'] } };
    expect(userHidingFor(sites, 'a.com')).toEqual(['.ad']);
    expect(userHidingFor(sites, 'b.com')).toEqual([]);
    expect(userHidingFor(sites, 'www.a.com')).toEqual([]);
  });
});
