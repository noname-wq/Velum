import { describe, expect, it } from 'vitest';
import {
  applyRuleUpdate,
  canUncloak,
  cloakedBy,
  decide,
  decideResponse,
  FrameAllowances,
  headersMatch,
  modifyHeaders,
  noteMatch,
  MATCHES_PER_TAB,
  prepareRequest,
  redirectTarget,
  regexSupport,
  RuleIndex,
  transformUrl,
  urlFilterHost,
  urlFilterToken,
  type AllowAllFrame,
  type MatchedRule,
  type NetRule,
  type RequestDetails,
  uncloakedBlock,
  uncloakedRequest,
} from '../src/engine/webrequest-core';
import { levelRules, pausedSiteRules, siteExceptionRules, USER_PRIORITY } from '../src/engine/dnr';
import { cleanUrl, privacyRules } from '../src/engine/privacy';

const UNWRAP_PAGE = 'moz-extension://uuid/unwrap.html';
const ext = (path: string) => `moz-extension://uuid${path}`;

const req = (d: Partial<RequestDetails> & { url: string }) =>
  prepareRequest({ type: 'script', documentUrl: 'https://site.com/', tabId: 1, ...d })!;

const block = (id: number, condition: NetRule['condition'], priority = 1): NetRule => ({ id, priority, action: { type: 'block' }, condition });
const allow = (id: number, condition: NetRule['condition'], priority = 1): NetRule => ({ id, priority, action: { type: 'allow' }, condition });

/** The action taken for a request, with the rule that took it. */
function outcome(indexes: RuleIndex[], d: Partial<RequestDetails> & { url: string }, inherited: AllowAllFrame | null = null) {
  const r = req(d);
  const dec = decide(indexes, r, inherited);
  const w = dec.winner;
  if (!w) return dec.inherited ? 'allowAllRequests(inherited)' : 'none';
  const target = redirectTarget(w, r, ext);
  return `${w.rule.action.type}:${w.rulesetId}:${w.rule.id}${target ? ` → ${target}` : ''}`;
}

describe('urlFilterToken', () => {
  it('picks the longest run bounded on both sides', () => {
    expect(urlFilterToken('||ads.example.com^')).toBe('example');
    expect(urlFilterToken('/banner/ad.js')).toBe('banner');
    expect(urlFilterToken('|https://cdn.tracker.io/x')).toBe('tracker');
  });

  it('never picks a run that a wildcard or an open end could extend', () => {
    // `ads` could be the end of `myads`; `js` could continue as `json`.
    expect(urlFilterToken('ads.js')).toBeNull();
    expect(urlFilterToken('*tracking*')).toBeNull();
    expect(urlFilterToken('/pixel*')).toBeNull();
    expect(urlFilterToken('/pixel.gif|')).toBe('pixel');
  });
});

describe('urlFilterHost', () => {
  it('takes the host only when a separator ends it', () => {
    expect(urlFilterHost('||ads.example.com^')).toBe('ads.example.com');
    expect(urlFilterHost('||ads.example.com/path*')).toBe('ads.example.com');
    expect(urlFilterHost('||ads.example.com^|')).toBe('ads.example.com');
    expect(urlFilterHost('||ads.example.com')).toBeNull();
    expect(urlFilterHost('||ads.*.com^')).toBeNull();
    expect(urlFilterHost('||localhost^')).toBeNull();
    expect(urlFilterHost('|https://a.com/')).toBeNull();
  });
});

describe('combined index', () => {
  it('names each match after its own ruleset and skips disabled rules per ruleset', () => {
    const index = new RuleIndex([
      { rulesetId: 'ads-a', rules: [block(1, { urlFilter: '||a.com^' }), block(2, { urlFilter: '||b.com^' })], disabled: [2] },
      { rulesetId: 'trackers-b', rules: [block(2, { urlFilter: '||b.com^' }), block(3, { urlFilter: '||c.com^', responseHeaders: [{ header: 'x' }] })] },
    ]);
    expect(index.size).toBe(3);
    expect(outcome([index], { url: 'https://a.com/x' })).toBe('block:ads-a:1');
    expect(outcome([index], { url: 'https://sub.b.com/x' })).toBe('block:trackers-b:2');
    expect(outcome([index], { url: 'https://b.community/x' })).toBe('none');
    expect(decideResponse([index], req({ url: 'https://c.com/' }), 0, [{ name: 'X' }])?.rulesetId).toBe('trackers-b');
  });
});

describe('prepareRequest', () => {
  it('drops the fragment and works out the party', () => {
    const r = req({ url: 'https://cdn.Tracker.io/a.js#x', documentUrl: 'https://www.site.com/page' });
    expect(r.url).toBe('https://cdn.Tracker.io/a.js');
    expect(r.host).toBe('cdn.tracker.io');
    expect(r.hostSuffixes).toEqual(['cdn.tracker.io', 'tracker.io', 'io']);
    expect(r.thirdParty).toBe(true);
    expect(req({ url: 'https://static.site.com/a.js', documentUrl: 'https://www.site.com/' }).thirdParty).toBe(false);
  });

  it('takes a page’s initiator from the page that navigated, and ignores other schemes', () => {
    const page = prepareRequest({ url: 'https://a.com/', type: 'main_frame', documentUrl: 'https://b.com/', originUrl: undefined })!;
    expect(page.initiatorHost).toBeUndefined();
    expect(page.thirdParty).toBe(false);
    expect(prepareRequest({ url: 'moz-extension://x/a.js', type: 'script' })).toBeNull();
    expect(prepareRequest({ url: 'data:text/plain,a', type: 'script' })).toBeNull();
  });

  it('keeps IPv6 hosts in brackets, as Chromium’s domain conditions see them', () => {
    const r = req({ url: 'http://[2001:db8::1]:8080/a.js', documentUrl: 'http://[::1]:8123/' });
    expect(r.host).toBe('[2001:db8::1]');
    expect(r.hostSuffixes).toEqual(['[2001:db8::1]']);
    expect(r.initiatorHost).toBe('[::1]');
    expect(r.thirdParty).toBe(true);
    expect(req({ url: 'http://[::1]:9000/a.js', documentUrl: 'http://[::1]:8123/' }).thirdParty).toBe(false);
  });
});

describe('decide', () => {
  const easylist = new RuleIndex('ads-easylist', [
    block(1, { urlFilter: '||ads.example.com^' }),
    block(2, { requestDomains: ['doubleclick.net', 'adnxs.com'] }),
    allow(3, { urlFilter: '||ads.example.com/ok.js', resourceTypes: ['script'] }, 100),
    block(4, { urlFilter: '/banner/', excludedInitiatorDomains: ['news.com'] }),
    block(5, { urlFilter: '||popular.com^', resourceTypes: ['main_frame'] }),
    block(6, { regexFilter: '^https://[a-z]+\\.cdn\\.net/ad[0-9]+\\.js', resourceTypes: ['script'] }),
    block(7, { urlFilter: '||important.com^' }, 1_000_100),
    block(8, { initiatorDomains: ['tracky.org'], domainType: 'thirdParty' }),
  ]);

  it('blocks by request domain, URL token, regex and initiator', () => {
    expect(outcome([easylist], { url: 'https://ads.example.com/x.js' })).toBe('block:ads-easylist:1');
    expect(outcome([easylist], { url: 'https://stats.g.doubleclick.net/p' })).toBe('block:ads-easylist:2');
    expect(outcome([easylist], { url: 'https://img.com/banner/1.png', type: 'image' })).toBe('block:ads-easylist:4');
    expect(outcome([easylist], { url: 'https://img.com/banner/1.png', type: 'image', documentUrl: 'https://www.news.com/' })).toBe('none');
    expect(outcome([easylist], { url: 'https://x.cdn.net/ad12.js' })).toBe('block:ads-easylist:6');
    expect(outcome([easylist], { url: 'https://x.cdn.net/ad12.js', type: 'image' })).toBe('none');
    expect(outcome([easylist], { url: 'https://cdn.other.com/a.js', documentUrl: 'https://tracky.org/' })).toBe('block:ads-easylist:8');
    expect(outcome([easylist], { url: 'https://cdn.tracky.org/a.js', documentUrl: 'https://tracky.org/' })).toBe('none');
    expect(outcome([easylist], { url: 'https://example.org/' })).toBe('none');
  });

  it('skips pages unless a rule names main_frame', () => {
    expect(outcome([easylist], { url: 'https://ads.example.com/', type: 'main_frame' })).toBe('none');
    expect(outcome([easylist], { url: 'https://popular.com/', type: 'main_frame' })).toBe('block:ads-easylist:5');
  });

  it('lets the higher priority win, and allow win a tie', () => {
    expect(outcome([easylist], { url: 'https://ads.example.com/ok.js' })).toBe('allow:ads-easylist:3');
    const tie = new RuleIndex('t', [block(1, { urlFilter: '||a.com^' }, 5), allow(2, { urlFilter: '||a.com^' }, 5)]);
    expect(outcome([tie], { url: 'https://a.com/x' })).toBe('allow:t:2');
  });

  it('keeps user exceptions above $important rules and levels below them', () => {
    const dynamic = new RuleIndex('_dynamic', [
      ...siteExceptionRules({ 'site.com': ['important.com'] }),
      ...levelRules({ strict: { all: false, hosts: [] }, lockdown: { all: true, hosts: ['site.com'] } }),
    ] as NetRule[]);
    expect(outcome([dynamic, easylist], { url: 'https://important.com/a.js' })).toBe('allow:_dynamic:100000');
    expect(outcome([dynamic, easylist], { url: 'https://important.com/a.png', type: 'image', documentUrl: 'https://b.com/' })).toBe('block:ads-easylist:7');
    // Lockdown blocks third-party scripts except on site.com, above list exceptions.
    expect(outcome([dynamic, easylist], { url: 'https://ads.example.com/ok.js', documentUrl: 'https://b.com/' })).toBe('block:_dynamic:3');
    expect(outcome([dynamic, easylist], { url: 'https://ads.example.com/ok.js' })).toBe('allow:ads-easylist:3');
  });

  it('carries a paused site’s allowAllRequests to its frames and subresources', () => {
    const paused = new RuleIndex('_dynamic', pausedSiteRules(['site.com']) as NetRule[]);
    const frames = new FrameAllowances();
    const page = decide([paused, easylist], req({ url: 'https://site.com/', type: 'main_frame', documentUrl: undefined }), null);
    expect(page.winner?.rule.action.type).toBe('allowAllRequests');
    frames.set(1, 0, page.frameAllowAll);
    // A frame of the page inherits it, and so do the frame's requests.
    const frame = decide([paused, easylist], req({ url: 'https://ads.example.com/f.html', type: 'sub_frame' }), frames.get(1, 0));
    expect(frame.winner?.rule.id).toBe(7);
    frames.set(1, 7, frame.frameAllowAll);
    const sub = decide([paused, easylist], req({ url: 'https://ads.example.com/x.js', documentUrl: 'https://ads.example.com/f.html' }), frames.get(1, 7, [0]));
    expect(sub.winner).toBeNull();
    expect(sub.inherited?.priority).toBe(USER_PRIORITY);
    // A new page in the tab starts without it.
    frames.set(1, 0, null);
    expect(frames.get(1, 7)).toBeNull();
    expect(outcome([paused, easylist], { url: 'https://ads.example.com/x.js', documentUrl: 'https://b.com/' }, frames.get(1, 0))).toBe('block:ads-easylist:1');
  });

  it('lets a paused site’s requests through before allowAllRequests is in place', () => {
    const paused = new RuleIndex('_dynamic', pausedSiteRules(['site.com']) as NetRule[]);
    expect(outcome([paused, easylist], { url: 'https://ads.example.com/x.js' })).toBe('allow:_dynamic:7');
    // Pages it links to are not covered.
    expect(outcome([paused, easylist], { url: 'https://popular.com/', type: 'main_frame' })).toBe('block:ads-easylist:5');
    expect(pausedSiteRules([])).toEqual([]);
  });

  it('does not let a list allowAllRequests outrank a higher block', () => {
    const lists = new RuleIndex('l', [
      { id: 1, priority: 50, action: { type: 'allowAllRequests' }, condition: { urlFilter: '||shop.com^', resourceTypes: ['main_frame'] } },
      block(2, { urlFilter: '||ads.example.com^' }, 100),
      block(3, { urlFilter: '||tracker.io^' }, 10),
    ]);
    const page = decide([lists], req({ url: 'https://shop.com/', type: 'main_frame' }), null);
    const inherited = page.frameAllowAll!;
    expect(decide([lists], req({ url: 'https://ads.example.com/a.js', documentUrl: 'https://shop.com/' }), inherited).winner?.rule.id).toBe(2);
    expect(decide([lists], req({ url: 'https://tracker.io/a.js', documentUrl: 'https://shop.com/' }), inherited).inherited?.ruleId).toBe(1);
  });

  it('scopes session rules to their tab', () => {
    const session = new RuleIndex('_session', [
      { id: 42, priority: USER_PRIORITY, action: { type: 'allow' }, condition: { tabIds: [42], requestDomains: ['ads.example.com'] } },
    ]);
    expect(outcome([session, easylist], { url: 'https://ads.example.com/a.js', tabId: 42 })).toBe('allow:_session:42');
    expect(outcome([session, easylist], { url: 'https://ads.example.com/a.js', tabId: 7 })).toBe('block:ads-easylist:1');
  });

  it('applies modifyHeaders above the highest allow, and not to blocked requests', () => {
    const rules = new RuleIndex('_dynamic', privacyRules({ cleanLinks: false, unwrapLinks: false, gpc: true }, UNWRAP_PAGE) as NetRule[]);
    const pause = new RuleIndex('p', [allow(9, { requestDomains: ['paused.com'] }, USER_PRIORITY)]);
    const gpc = decide([rules, pause, easylist], req({ url: 'https://example.org/', type: 'main_frame' }), null);
    expect(gpc.headers.map((h) => h.rule.id)).toEqual([4]);
    expect(modifyHeaders([{ name: 'Accept', value: '*/*' }], gpc.headers, 'requestHeaders')).toEqual([
      { name: 'Accept', value: '*/*' },
      { name: 'Sec-GPC', value: '1' },
    ]);
    expect(decide([rules, pause, easylist], req({ url: 'https://paused.com/a.js' }), null).headers).toEqual([]);
    expect(decide([rules, pause, easylist], req({ url: 'https://ads.example.com/a.js' }), null).headers).toEqual([]);
  });

  it('skips disabled static rules', () => {
    const index = new RuleIndex('l', [block(1, { urlFilter: '||a.com^' }), block(2, { urlFilter: '||b.com^' })], [1]);
    expect(index.size).toBe(1);
    expect(outcome([index], { url: 'https://a.com/x' })).toBe('none');
    expect(outcome([index], { url: 'https://b.com/x' })).toBe('block:l:2');
  });
});

describe('IPv6 hosts', () => {
  // Chromium matches `[::1]` and never `::1` (checked with testMatchOutcome).
  const rules = new RuleIndex('user-mine', [
    block(1, { initiatorDomains: ['[::1]'], requestDomains: ['[2001:db8::1]'] }),
    block(2, { initiatorDomains: ['::1'] }),
    block(3, { requestDomains: ['2001:db8::1'] }),
    allow(4, { requestDomains: ['[2001:db8::1]'], excludedInitiatorDomains: ['[::1]'] }),
  ]);

  it('matches request and initiator domains only in brackets', () => {
    expect(outcome([rules], { url: 'http://[2001:db8::1]/a.js', documentUrl: 'http://[::1]:8123/' })).toBe('block:user-mine:1');
    expect(outcome([rules], { url: 'http://[2001:db8::1]/a.js', documentUrl: 'https://site.com/' })).toBe('allow:user-mine:4');
    expect(outcome([rules], { url: 'https://cdn.com/a.js', documentUrl: 'http://[::1]:8123/' })).toBe('none');
  });

  it('matches `||[::1]` URL filters', () => {
    const index = new RuleIndex('user-mine', [block(1, { urlFilter: '||[::1]^' })]);
    expect(outcome([index], { url: 'http://[::1]:3000/a.js' })).toBe('block:user-mine:1');
    expect(outcome([index], { url: 'http://[::2]:3000/a.js' })).toBe('none');
  });
});

describe('redirects', () => {
  it('sends $redirect rules to bundled resources', () => {
    const index = new RuleIndex('l', [
      { id: 1, priority: 10, action: { type: 'redirect', redirect: { extensionPath: '/redirects/noopjs.js' } }, condition: { urlFilter: '||ads.com/a.js', resourceTypes: ['script'] } },
    ]);
    expect(outcome([index], { url: 'https://ads.com/a.js' })).toBe('redirect:l:1 → moz-extension://uuid/redirects/noopjs.js');
  });

  it('cleans links and unwraps redirectors with the privacy rules', () => {
    const index = new RuleIndex('_dynamic', privacyRules({ cleanLinks: true, unwrapLinks: true, gpc: false }, UNWRAP_PAGE) as NetRule[]);
    const tracked = 'https://shop.com/item?id=3&utm_source=news&fbclid=abc#top';
    const r = req({ url: tracked, type: 'main_frame', documentUrl: undefined });
    const dec = decide([index], r, null);
    expect(redirectTarget(dec.winner!, r, ext)).toBe(cleanUrl('https://shop.com/item?id=3&utm_source=news&fbclid=abc'));
    const google = 'https://www.google.com/url?q=https%3A%2F%2Fexample.com%2F&sa=D';
    const g = req({ url: google, type: 'main_frame', documentUrl: undefined });
    expect(redirectTarget(decide([index], g, null).winner!, g, ext)).toBe(`${UNWRAP_PAGE}#${google}`);
    expect(outcome([index], { url: 'https://shop.com/item?id=3', type: 'main_frame' })).toBe('none');
  });

  it('upgrades the scheme and never redirects to the same address', () => {
    const index = new RuleIndex('l', [
      { id: 1, action: { type: 'upgradeScheme' }, condition: { requestDomains: ['old.com'] } },
      { id: 2, action: { type: 'redirect', redirect: { transform: { queryTransform: { removeParams: ['x'] } } } }, condition: { requestDomains: ['same.com'] } },
    ]);
    expect(outcome([index], { url: 'http://old.com/a.js' })).toBe('upgradeScheme:l:1 → https://old.com/a.js');
    expect(outcome([index], { url: 'https://same.com/a.js?y=1' })).toBe('redirect:l:2');
  });

  it('transforms queries without touching other parameters', () => {
    const url = 'https://a.com/p?keep=%7Bx%7D&ad=1&b=2';
    expect(transformUrl(url, { queryTransform: { removeParams: ['ad'] } })).toBe('https://a.com/p?keep=%7Bx%7D&b=2');
    expect(transformUrl(url, { queryTransform: { removeParams: ['ad', 'keep', 'b'] } })).toBe('https://a.com/p');
    expect(transformUrl(url, { queryTransform: { addOrReplaceParams: [{ key: 'b', value: '3' }, { key: 'c', value: 'z', replaceOnly: true }] } })).toBe(
      'https://a.com/p?keep=%7Bx%7D&ad=1&b=3',
    );
    expect(transformUrl(url, { query: '' })).toBe('https://a.com/p');
    expect(transformUrl(url, { scheme: 'http', host: 'b.com', path: '/q' })).toBe('http://b.com/q?keep=%7Bx%7D&ad=1&b=2');
  });
});

describe('response stage', () => {
  const index = new RuleIndex('l', [
    block(1, { urlFilter: '://www.*.css|', requestDomains: ['com'], domainType: 'thirdParty', resourceTypes: ['script'], responseHeaders: [{ header: 'popads-node' }] }, 128),
    { id: 2, priority: 1, action: { type: 'modifyHeaders', responseHeaders: [{ header: 'Content-Security-Policy', operation: 'append', value: "script-src 'self'" }] }, condition: { requestDomains: ['csp.com'], resourceTypes: ['main_frame'] } },
  ]);

  it('blocks on response headers only when they match', () => {
    const r = req({ url: 'https://www.pop.com/x.css' });
    const dec = decide([index], r, null);
    expect(dec.winner).toBeNull();
    expect(index.hasResponseStage).toBe(true);
    expect(decideResponse([index], r, dec.allowPriority, [{ name: 'Popads-Node', value: '1' }])?.rule.id).toBe(1);
    expect(decideResponse([index], r, dec.allowPriority, [{ name: 'Server', value: 'x' }])).toBeNull();
    // An allow rule of the request stage above it wins.
    expect(decideResponse([index], r, 500, [{ name: 'popads-node', value: '1' }])).toBeNull();
  });

  it('adds response headers', () => {
    const dec = decide([index], req({ url: 'https://csp.com/', type: 'main_frame' }), null);
    expect(modifyHeaders([{ name: 'content-security-policy', value: 'a' }], dec.headers, 'responseHeaders')).toEqual([
      { name: 'content-security-policy', value: 'a' },
      { name: 'Content-Security-Policy', value: "script-src 'self'" },
    ]);
  });

  it('matches header values with wildcards', () => {
    expect(headersMatch([{ header: 'content-type', values: ['text/*'] }], [{ name: 'Content-Type', value: 'text/html' }])).toBe(true);
    expect(headersMatch([{ header: 'content-type', values: ['text/*'], excludedValues: ['text/html'] }], [{ name: 'Content-Type', value: 'text/html' }])).toBe(false);
  });
});

describe('modifyHeaders', () => {
  it('lets the first rule settle set and remove', () => {
    const index = new RuleIndex('l', [
      { id: 1, priority: 9, action: { type: 'modifyHeaders', requestHeaders: [{ header: 'X-A', operation: 'remove' }] }, condition: { resourceTypes: ['script'] } },
      { id: 2, priority: 5, action: { type: 'modifyHeaders', requestHeaders: [{ header: 'x-a', operation: 'set', value: '2' }, { header: 'X-B', operation: 'set', value: '1' }] }, condition: { resourceTypes: ['script'] } },
    ]);
    const dec = decide([index], req({ url: 'https://a.com/x.js' }), null);
    expect(modifyHeaders([{ name: 'x-a', value: '0' }], dec.headers, 'requestHeaders')).toEqual([{ name: 'X-B', value: '1' }]);
    expect(modifyHeaders([], [], 'requestHeaders')).toBeNull();
  });
});

describe('rule updates', () => {
  it('replaces by id and refuses duplicates and bad regexes', () => {
    const a = block(1, { urlFilter: 'a' });
    expect(applyRuleUpdate([a], { removeRuleIds: [1], addRules: [block(1, { urlFilter: 'b' })] })).toEqual([block(1, { urlFilter: 'b' })]);
    expect(() => applyRuleUpdate([a], { addRules: [block(1, { urlFilter: 'c' })] })).toThrow(/unique/);
    expect(() => applyRuleUpdate([], { addRules: [block(2, { regexFilter: '(' })] })).toThrow(/regexFilter/);
    expect(() => applyRuleUpdate([], { addRules: [{ id: 3, action: { type: 'nope' }, condition: {} }] })).toThrow(/unknown action/);
    expect(regexSupport('^a+$')).toEqual({ isSupported: true });
    expect(regexSupport('a(').isSupported).toBe(false);
  });

  it('caps matched rules per tab', () => {
    const list: MatchedRule[] = [];
    for (let i = 0; i < MATCHES_PER_TAB + 10; i++) noteMatch(list, { rulesetId: 'l', ruleId: i, action: 'block', tabId: 1, timeStamp: i });
    expect(list).toHaveLength(MATCHES_PER_TAB);
    expect(list[0]!.ruleId).toBe(10);
  });
});

describe('CNAME uncloaking', () => {
  const lists = new RuleIndex([
    {
      rulesetId: 'trackers-easyprivacy',
      rules: [
        block(1, { requestDomains: ['tracker.example'] }),
        block(2, { urlFilter: '||cdn.example^', domainType: 'thirdParty' }),
        block(3, { urlFilter: '/collect' }),
      ],
    },
  ]);
  const exceptions = new RuleIndex([{ rulesetId: 'ads-easylist', rules: [allow(4, { requestDomains: ['metrics.site.com'] })] }]);

  it('checks only canonical names of another site', () => {
    expect(cloakedBy('metrics.site.com', 'site.tracker.example.')).toBe('site.tracker.example');
    expect(cloakedBy('metrics.site.com', 'METRICS.SITE.COM')).toBeNull();
    expect(cloakedBy('www.site.com', 'edge.site.com')).toBeNull();
    expect(cloakedBy('metrics.site.com', '203.0.113.7')).toBeNull();
    expect(cloakedBy('metrics.site.com', null)).toBeNull();
  });

  it('blocks a cloaked request by the canonical host, origin only, as a third party', () => {
    const r = req({ url: 'https://metrics.site.com/collect?id=1' });
    const u = uncloakedRequest(r, 'site.tracker.example');
    expect(u.url).toBe('https://site.tracker.example/');
    expect(u.thirdParty).toBe(true);
    expect(uncloakedBlock([lists], u, null)?.rule.id).toBe(1);
    // A path rule says nothing about the tracker's host.
    expect(uncloakedBlock([lists], uncloakedRequest(r, 'other.net'), null)).toBeNull();
    // `$third-party` rules see the canonical host's party.
    expect(uncloakedBlock([lists], uncloakedRequest(r, 'x.cdn.example'), null)?.rule.id).toBe(2);
  });

  it('leaves pages, exceptions, paused documents and addresses alone', () => {
    const plain = req({ url: 'https://metrics.site.com/a.js' });
    expect(canUncloak(plain, decide([lists], plain, null))).toBe(true);
    const page = req({ url: 'https://metrics.site.com/', type: 'main_frame' });
    expect(canUncloak(page, decide([lists], page, null))).toBe(false);
    expect(canUncloak(plain, decide([exceptions, lists], plain, null))).toBe(false);
    const paused: AllowAllFrame = { rulesetId: '_dynamic', ruleId: 1, priority: USER_PRIORITY };
    expect(canUncloak(plain, decide([lists], plain, paused))).toBe(false);
    const ip = req({ url: 'http://192.0.2.1/a.js' });
    expect(canUncloak(ip, decide([lists], ip, null))).toBe(false);
  });
});
