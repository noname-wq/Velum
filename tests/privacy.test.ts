import { describe, expect, it } from 'vitest';
import { RE2 } from '@adguard/re2-wasm';
import {
  CLEAN_LINKS_RULE_BASE,
  cleanUrl,
  GPC_RULE_ID,
  hasTrackingParam,
  isCleanLinksRule,
  isUnwrapBypassRule,
  isUnwrapRule,
  privacyRules,
  TRACKING_PARAM_REGEXES,
  TRACKING_PARAMS,
  UNWRAP_RULE_BASE,
  unwrapBypassRule,
} from '../src/engine/privacy';
import { matchesCondition, type RuleCondition } from '../src/engine/dnr-match';
import { AMP_REWRITES, REDIRECTORS, unwrapTarget } from '../src/engine/unwrap';
import { USER_PRIORITY } from '../src/engine/dnr';

/** Chrome's RE2 memory budget for a single `regexFilter` (as in the list compiler). */
const RE2_MAX_MEMORY = 1979;
const PAGE = 'chrome-extension://velum/unwrap.html';

describe('clean links', () => {
  it('matches only URLs that carry a tracking parameter', () => {
    expect(hasTrackingParam('https://shop.example/item?utm_source=news&id=7')).toBe(true);
    expect(hasTrackingParam('https://shop.example/?id=7&fbclid=abc')).toBe(true);
    expect(hasTrackingParam('https://shop.example/?gclid')).toBe(true);
    expect(hasTrackingParam('https://shop.example/?id=7&_hsenc=x#top')).toBe(true);
    expect(hasTrackingParam('https://shop.example/?id=7')).toBe(false);
    expect(hasTrackingParam('https://shop.example/utm_source=path-not-query')).toBe(false);
    expect(hasTrackingParam('https://shop.example/?xutm_source=1')).toBe(false);
    expect(hasTrackingParam('https://shop.example/?utm_sourcex=1')).toBe(false);
    expect(hasTrackingParam('https://shop.example/#?utm_source=1')).toBe(false);
  });

  it('every tracking parameter is matched by some rule', () => {
    for (const p of TRACKING_PARAMS) expect(hasTrackingParam(`https://a.example/?${p}=1`), p).toBe(true);
  });

  it('removes tracking parameters and keeps the rest', () => {
    expect(cleanUrl('https://shop.example/item?utm_source=news&id=7&fbclid=x#reviews')).toBe(
      'https://shop.example/item?id=7#reviews',
    );
  });

  it('keeps each regex within Chrome’s RE2 memory budget', () => {
    expect(TRACKING_PARAM_REGEXES.length).toBeGreaterThan(1);
    for (const re of TRACKING_PARAM_REGEXES) expect(() => new RE2(re, 'u', RE2_MAX_MEMORY)).not.toThrow();
  });

  it('builds redirect rules below the user’s own exceptions', () => {
    const rules = privacyRules({ cleanLinks: true, unwrapLinks: false, gpc: false }, PAGE);
    expect(rules).toHaveLength(TRACKING_PARAM_REGEXES.length);
    rules.forEach((r, i) => {
      expect(r.id).toBe(CLEAN_LINKS_RULE_BASE + i);
      expect(isCleanLinksRule(r.id)).toBe(true);
      expect(r.priority).toBe(USER_PRIORITY - 1);
      expect(r.action.type).toBe('redirect');
      expect(r.action.redirect?.transform?.queryTransform?.removeParams).toEqual([...TRACKING_PARAMS]);
      expect(r.condition.resourceTypes).toEqual(['main_frame', 'sub_frame']);
    });
  });
});

describe('Global Privacy Control', () => {
  it('sets the Sec-GPC header on every request', () => {
    const [rule] = privacyRules({ cleanLinks: false, unwrapLinks: false, gpc: true }, PAGE);
    expect(rule).toMatchObject({
      id: GPC_RULE_ID,
      priority: USER_PRIORITY - 1,
      action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Sec-GPC', operation: 'set', value: '1' }] },
    });
    expect(rule!.condition.resourceTypes).toContain('main_frame');
    expect(rule!.condition.resourceTypes).toContain('xmlhttprequest');
    expect(isCleanLinksRule(GPC_RULE_ID)).toBe(false);
  });

  it('adds nothing when both are off', () => {
    expect(privacyRules({ cleanLinks: false, unwrapLinks: false, gpc: false }, PAGE)).toEqual([]);
  });
});

describe('link unwrapping', () => {
  const dest = 'https://news.example/story?id=7&ref=a';
  const enc = encodeURIComponent(dest);

  it.each([
    [`https://www.google.com/url?sa=t&rct=j&q=${enc}&ved=2ah`],
    [`https://www.google.co.uk/url?q=${dest.replace('&', '%26')}&sa=D`],
    [`http://www.google.com.ua/url?url=${enc}`],
    [`https://www.youtube.com/redirect?event=video_description&redir_token=x&q=${enc}`],
    [`https://l.facebook.com/l.php?u=${enc}&h=AT0x`],
    [`https://lm.facebook.com/l.php?u=${enc}`],
    [`https://l.messenger.com/l.php?u=${enc}`],
    [`https://l.instagram.com/?u=${enc}&e=AT1`],
    [`https://l.threads.net/?u=${enc}`],
    [`https://out.reddit.com/t3_abc?url=${enc}&token=x&app_name=web`],
    [`https://www.linkedin.com/redir/redirect?url=${enc}&urlhash=x`],
    [`https://steamcommunity.com/linkfilter/?u=${enc}`],
    [`https://steamcommunity.com/linkfilter/?url=${enc}`],
    [`https://vk.com/away.php?to=${enc}&cc_key=`],
    [`https://slack-redir.net/link?url=${enc}`],
    [`https://t.umblr.com/redirect?z=${enc}&t=x`],
    [`https://duckduckgo.com/l/?uddg=${enc}&rut=x`],
    [`https://www.bing.com/ck/a?!&&p=abc&ptn=3&u=a1${Buffer.from(dest).toString('base64url')}&ntb=1`],
    [`https://r.search.yahoo.com/_ylt=Aw/RV=2/RE=1/RO=10/RU=${enc}/RK=2/RS=x-`],
  ])('unwraps %s', (url) => {
    expect(unwrapTarget(url)).toBe(dest);
  });

  it('rewrites AMP addresses to the publisher’s page', () => {
    expect(unwrapTarget('https://www.google.com/amp/s/news.example/amp/story.html')).toBe('https://news.example/amp/story.html');
    expect(unwrapTarget('https://news-example.cdn.ampproject.org/c/s/news.example/amp/story?x=1')).toBe(
      'https://news.example/amp/story?x=1',
    );
    expect(unwrapTarget('https://news-example.cdn.ampproject.org/v/s/news.example/a')).toBe('https://news.example/a');
    expect(unwrapTarget('https://www.google.com/amp/s/localhost')).toBeNull();
  });

  it('leaves other addresses alone', () => {
    for (const url of [
      'https://www.google.com/search?q=https%3A%2F%2Fnews.example',
      'https://www.google.com/url?q=/search%3Fq%3Dx',
      `https://www.google.com/url?xq=${enc}`,
      `https://l.facebook.com/l.php?u=javascript%3Aalert(1)`,
      `https://evil.example/l.php?u=${enc}`,
      `https://www.google.com.evil.example/url?q=${enc}`,
      'https://www.bing.com/ck/a?u=a1bm90LWEtdXJs',
      'https://news.example/',
    ])
      expect(unwrapTarget(url), url).toBeNull();
  });

  it('never yields a non-web destination', () => {
    const js = 'javascript:alert(1)//https://x';
    expect(unwrapTarget(`https://www.google.com/url?q=${encodeURIComponent(js)}`)).toBeNull();
  });

  it('keeps each regex within Chrome’s RE2 memory budget', () => {
    for (const re of [...REDIRECTORS.map((r) => r.pattern), ...AMP_REWRITES.map((a) => a.pattern)])
      expect(() => new RE2(re, 'u', RE2_MAX_MEMORY), re).not.toThrow();
  });

  it('builds main-frame redirect rules to the unwrap page and the publisher', () => {
    const rules = privacyRules({ cleanLinks: false, unwrapLinks: true, gpc: false }, PAGE);
    expect(rules).toHaveLength(REDIRECTORS.length + AMP_REWRITES.length);
    rules.forEach((r, i) => {
      expect(r.id).toBe(UNWRAP_RULE_BASE + i);
      expect(isUnwrapRule(r.id) && !isCleanLinksRule(r.id)).toBe(true);
      expect(r.priority).toBe(USER_PRIORITY - 1);
      expect(r.condition.resourceTypes).toEqual(['main_frame']);
    });
    expect(rules[0]!.action.redirect?.regexSubstitution).toBe(`${PAGE}#\\0`);
    expect(rules.at(-1)!.action.redirect?.regexSubstitution).toBe('https://\\1');
  });

  it('matches the whole redirector address, so Firefox keeps all of it in the fragment', () => {
    const url = 'https://www.youtube.com/redirect?event=video_description&q=https%3A%2F%2Fnews.example%2Fa&v=x';
    const rules = privacyRules({ cleanLinks: false, unwrapLinks: true, gpc: false }, PAGE);
    const yt = rules[REDIRECTORS.findIndex((r) => r.name === 'YouTube')]!;
    const m = new RegExp(yt.condition.regexFilter!).exec(url);
    expect(m?.[0]).toBe(url);
    expect(unwrapTarget(m![0])).toBe('https://news.example/a');
    for (const r of rules.slice(0, REDIRECTORS.length))
      expect(() => new RE2(r.condition.regexFilter!, 'u', RE2_MAX_MEMORY)).not.toThrow();
  });

  it('lets one redirector address through in one tab, however long', () => {
    const matches = (address: string) => matchesCondition(rule.condition as RuleCondition, { url: address, type: 'main_frame' });
    const url = `https://www.youtube.com/redirect?event=${'x'.repeat(4000)}&q=https%3A&v=(1)`;
    const rule = unwrapBypassRule(2_099_999_999, 7, `${url}#frag`);
    expect(isUnwrapBypassRule(rule.id)).toBe(true);
    expect(isUnwrapBypassRule(2 ** 31 - 1)).toBe(false);
    expect(isUnwrapBypassRule(7)).toBe(false);
    expect(rule.action.type).toBe('allow');
    expect(rule.priority).toBe(USER_PRIORITY - 1);
    expect(rule.condition).toMatchObject({ tabIds: [7], resourceTypes: ['main_frame'] });
    expect(matches(url)).toBe(true);
    expect(matches(url.replace('(1)', '(2)'))).toBe(false);
  });
});
