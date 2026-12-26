import { beforeAll, describe, expect, it } from 'vitest';
import { Filter, FilterConverter } from '@adguard/dnr-converter';
import {
  keptByUser,
  matchPopup,
  pageExceptionHost,
  pageExceptionRule,
  popupRuleOf,
  sameAddress,
  splitPopup,
  type PopupRule,
  type PopupSource,
} from '../src/engine/popups-core';

beforeAll(async () => {
  // As in `scripts/build-lists.ts`: no DNR API in Node.
  const entry = new URL(import.meta.resolve('@adguard/dnr-converter'));
  const mod = (await import(new URL('./re2-regexp/re2-validator.js', entry).href)) as {
    re2Validator: { setValidator(fn: (re: string) => Promise<boolean>): void };
  };
  mod.re2Validator.setValidator(async () => true);
});

/** A list as the compilers make it: its `$popup` filters converted, page exceptions added. */
async function source(rulesetId: string, ...filters: string[]): Promise<PopupSource> {
  const popups = new Map(filters.flatMap((f) => (splitPopup(f).popup ? [[splitPopup(f).popup!, f] as const] : [])));
  const rules: PopupSource['rules'][number][] = [];
  if (popups.size) {
    const [result] = await new FilterConverter().convert([new Filter(1, [...popups.keys()].join('\n'))], { resourcesPath: '/r', withSourceMap: true });
    for (const rule of (await result!.ruleset.getDeclarativeRules()) as unknown as (PopupRule & { id: number })[]) {
      const [first] = await result!.ruleset.getRulesById(rule.id);
      rules.push({ rule: popupRuleOf(rule)!, source: popups.get(first!.sourceRule)! });
    }
  }
  for (const f of filters) {
    const host = pageExceptionHost(f);
    if (host) rules.push({ rule: pageExceptionRule(host), source: f });
  }
  return { rulesetId, rules };
}

const AD = 'https://ads.example/land?x=1';
const decide = async (url: string, opener: string | string[], ...filters: string[]) =>
  matchPopup(url, [opener].flat(), [await source('list', ...filters)])?.action ?? null;

describe('splitting `$popup` out of a filter', () => {
  it('converts pop-up filters as frame filters, keeping their other options', () => {
    expect(splitPopup('||ads.example^$popup')).toEqual({ popup: '||ads.example^$subdocument', rest: null });
    expect(splitPopup('||ads.example^$popup,third-party,domain=a.com|~b.a.com')).toEqual({
      popup: '||ads.example^$subdocument,third-party,domain=a.com|~b.a.com',
      rest: null,
    });
    expect(splitPopup('@@||ads.example^$popup')).toEqual({ popup: '@@||ads.example^$subdocument', rest: null });
    expect(splitPopup('$popup,domain=a.com,badfilter').popup).toBe('$subdocument,domain=a.com,badfilter');
  });

  it('keeps the other request types of a mixed filter for the network rules', () => {
    expect(splitPopup('||ads.example^$script,popup,3p')).toEqual({ popup: '||ads.example^$subdocument,3p', rest: '||ads.example^$script,3p' });
    expect(splitPopup('||ads.example^$doc,popup').rest).toBe('||ads.example^$doc');
  });

  it('leaves every other filter alone', () => {
    for (const f of ['||ads.example^', '||ads.example/popup$script', '*$popunder,3p,domain=a.com', '/x\\.com$/', '||a.example^$~popup', '||a.example/?a=$popup-x&b']) {
      expect(splitPopup(f)).toEqual({ popup: null, rest: f });
    }
  });

  it('finds the site of a page exception', () => {
    expect(pageExceptionHost('@@||shop.example^$document')).toBe('shop.example');
    expect(pageExceptionHost('@@||shop.example^$doc,subdocument')).toBe('shop.example');
    for (const f of ['@@||shop.example^', '@@||shop.example/cart$document', '@@||shop.example^$elemhide', '@@||shop.example^$document,domain=a.com', '||shop.example^$document', '@@||shop.example^$doc,removeparam']) {
      expect(pageExceptionHost(f)).toBeNull();
    }
  });
});

describe('matching an opened tab', () => {
  it('blocks a listed address and nothing else', async () => {
    expect(await decide(AD, 'site.example', '||ads.example^$popup')).toBe('block');
    expect(await decide('https://news.example/', 'site.example', '||ads.example^$popup')).toBeNull();
    expect(await decide('https://notads.example/', 'site.example', '||ads.example^$popup')).toBeNull();
  });

  it('follows `3p` and `domain=` by the page that opened the tab', async () => {
    expect(await decide(AD, 'www.ads.example', '||ads.example^$popup,3p')).toBeNull();
    expect(await decide(AD, 'site.example', '||ads.example^$popup,3p')).toBe('block');
    expect(await decide(AD, 'site.example', '||ads.example^$popup,domain=other.example')).toBeNull();
    expect(await decide(AD, 'www.site.example', '$popup,domain=site.example')).toBe('block');
    // The frame that opened the tab counts as well as the page around it.
    expect(await decide(AD, ['site.example', 'frame.example'], '||ads.example^$popup,domain=frame.example')).toBe('block');
  });

  it('lets exceptions win across lists, except over `important`', async () => {
    const block = await source('ads-one', '||ads.example^$popup,domain=site.example');
    const allow = await source('ads-two', '@@||ads.example^$popup');
    for (const lists of [[block, allow], [allow, block]]) {
      expect(matchPopup(AD, ['site.example'], lists)).toMatchObject({ rulesetId: 'ads-two', action: 'allow' });
    }
    const important = await source('ads-three', '||ads.example^$popup,important');
    expect(matchPopup(AD, ['site.example'], [allow, important])).toMatchObject({ rulesetId: 'ads-three', action: 'block' });
  });

  it('honours page exceptions for the opener', async () => {
    expect(await decide(AD, 'shop.example', '||ads.example^$popup', '@@||shop.example^$document')).toBe('allow');
    expect(await decide(AD, 'site.example', '||ads.example^$popup', '@@||shop.example^$document')).toBe('block');
  });

  it('drops filters a `badfilter` cancels', async () => {
    expect(await decide(AD, 'a.example', '$popup,domain=a.example', '$popup,domain=a.example,badfilter')).toBeNull();
  });

  it('names the filter, with the domain of a merged rule', () => {
    const rule = { priority: 101, action: { type: 'block' }, condition: { requestDomains: ['ads.example', 'pop.example'], resourceTypes: ['main_frame'] } };
    expect(matchPopup('https://x.pop.example/', ['site.example'], [{ rulesetId: 'ads-one', rules: [{ rule, source: '||{host}^$popup' }] }])).toEqual({
      rulesetId: 'ads-one',
      ruleId: 1,
      action: 'block',
      filter: '||pop.example^$popup',
    });
  });
});

describe('the user’s choices', () => {
  const none = { all: false, hosts: [] };

  it('keeps tabs of paused sites, opened from them or shown in them', () => {
    const sites = { 'site.example': { enabled: false } };
    expect(keptByUser('ads.example', 'www.site.example', sites, null)).toBe(true);
    expect(keptByUser('site.example', 'other.example', sites, null)).toBe(true);
    expect(keptByUser('ads.example', 'other.example', sites, null)).toBe(false);
  });

  it('keeps hosts allowed on the opener only', () => {
    const sites = { 'site.example': { enabled: true, allow: ['ads.example'] } };
    expect(keptByUser('go.ads.example', 'site.example', sites, null)).toBe(true);
    expect(keptByUser('ads.example', 'other.example', sites, null)).toBe(false);
  });

  it('follows a running “Fix this site” test', () => {
    expect(keptByUser('ads.example', 'site.example', {}, { ...none, all: true })).toBe(true);
    expect(keptByUser('ads.example', 'site.example', {}, { ...none, hosts: ['ads.example'] })).toBe(true);
    expect(keptByUser('ads.example', 'site.example', {}, { ...none, hosts: ['cdn.example'] })).toBe(false);
  });

  it('compares a clicked link with the address of the tab', () => {
    expect(sameAddress('https://a.example/x#top', 'https://a.example/x')).toBe(true);
    expect(sameAddress('http://a.example/x', 'https://a.example/x')).toBe(true);
    expect(sameAddress('https://a.example/x', 'https://a.example/y')).toBe(false);
    expect(sameAddress('javascript:void(0)', 'https://a.example/')).toBe(false);
    expect(sameAddress('', 'https://a.example/')).toBe(false);
  });
});
