import { describe, expect, it } from 'vitest';
import { changedLogTabs, fromExtensionPage, isLogRelayMessage } from '../src/engine/request-log-relay-core';
import { hostMatches, matchesCondition, siteOf, toResourceType, urlFilterToRegExp, type Rule } from '../src/engine/dnr-match';
import {
  attribute,
  filterText,
  MAX_ENTRIES,
  newTabLog,
  summarize,
  upsertEntry,
  type LogEntry,
  type RuleMatch,
} from '../src/engine/request-log-core';
import { mergeDomainRules } from '../scripts/lib/optimize';

describe('urlFilter', () => {
  const m = (filter: string, url: string) => urlFilterToRegExp(filter).test(url);

  it('anchors || to a domain label', () => {
    expect(m('||ads.com^', 'https://ads.com/x')).toBe(true);
    expect(m('||ads.com^', 'https://cdn.ads.com/x')).toBe(true);
    expect(m('||ads.com^', 'https://badads.com/x')).toBe(false);
    expect(m('||ads.com^', 'https://ads.com.evil.org/')).toBe(false);
  });

  it('treats ^ as a separator or the end of the URL', () => {
    expect(m('/banner^', 'https://x.com/banner?a')).toBe(true);
    expect(m('/banner^', 'https://x.com/banner')).toBe(true);
    expect(m('/banner^', 'https://x.com/banners')).toBe(false);
  });

  it('supports wildcards, start and end anchors, case-insensitively', () => {
    expect(m('/ads/*.gif|', 'https://x.com/ADS/a/b.gif')).toBe(true);
    expect(m('/ads/*.gif|', 'https://x.com/ads/b.gif?x')).toBe(false);
    expect(m('|https://x.com/', 'https://x.com/a')).toBe(true);
    expect(m('|https://x.com/', 'http://y.com/https://x.com/')).toBe(false);
    expect(m('a.b?c', 'https://x.com/a.b?c')).toBe(true);
  });
});

describe('matchesCondition', () => {
  const req = (url: string, type = 'script', initiatorHost?: string) => ({
    url,
    type: toResourceType(type),
    method: 'GET',
    ...(initiatorHost ? { initiatorHost } : {}),
  });

  it('applies resource types, excluding main_frame by default', () => {
    expect(matchesCondition({ urlFilter: '||a.com^' }, req('https://a.com/', 'main_frame'))).toBe(false);
    expect(matchesCondition({ urlFilter: '||a.com^', resourceTypes: ['main_frame'] }, req('https://a.com/', 'main_frame'))).toBe(true);
    expect(matchesCondition({ urlFilter: '||a.com^', excludedResourceTypes: ['script'] }, req('https://a.com/x.js'))).toBe(false);
    expect(matchesCondition({ urlFilter: '||a.com^', resourceTypes: ['image'] }, req('https://a.com/x.gif', 'imageset'))).toBe(true);
  });

  it('applies request and initiator domains', () => {
    const c = { requestDomains: ['track.com'], excludedInitiatorDomains: ['track.com'], initiatorDomains: ['news.co.uk'] };
    expect(matchesCondition(c, req('https://px.track.com/p', 'image', 'www.news.co.uk'))).toBe(true);
    expect(matchesCondition(c, req('https://px.track.com/p', 'image', 'other.org'))).toBe(false);
    expect(matchesCondition(c, req('https://nottrack.com/p', 'image', 'news.co.uk'))).toBe(false);
  });

  it('matches IPv6 hosts in brackets, as Chromium does', () => {
    const c = { requestDomains: ['[2001:db8::1]'], initiatorDomains: ['[::1]'] };
    expect(matchesCondition(c, req('http://[2001:db8::1]:8080/p', 'image', '[::1]'))).toBe(true);
    expect(matchesCondition({ requestDomains: ['2001:db8::1'] }, req('http://[2001:db8::1]/p', 'image'))).toBe(false);
    expect(matchesCondition({ initiatorDomains: ['::1'] }, req('https://a.com/p', 'image', '[::1]'))).toBe(false);
  });

  it('decides first- and third-party by registrable domain', () => {
    const third = { urlFilter: '||cdn.com^', domainType: 'thirdParty' as const };
    expect(matchesCondition(third, req('https://cdn.com/a.js', 'script', 'site.org'))).toBe(true);
    expect(matchesCondition(third, req('https://img.cdn.com/a.js', 'script', 'www.cdn.com'))).toBe(false);
    expect(siteOf('a.b.example.co.uk')).toBe('example.co.uk');
    expect(siteOf('a.b.example.com')).toBe('example.com');
    expect(siteOf('10.0.0.1')).toBe('10.0.0.1');
  });

  it('applies regexFilter and methods', () => {
    expect(matchesCondition({ regexFilter: '^https://x\\.com/\\d+\\.js' }, req('https://x.com/123.js'))).toBe(true);
    expect(matchesCondition({ regexFilter: '^https://x\\.com/\\d+\\.js' }, req('https://x.com/a.js'))).toBe(false);
    expect(matchesCondition({ urlFilter: '||x.com^', requestMethods: ['post'] }, req('https://x.com/'))).toBe(false);
  });

  it('matches hosts on label boundaries', () => {
    expect(hostMatches('a.b.com', 'b.com')).toBe(true);
    expect(hostMatches('ab.com', 'b.com')).toBe(false);
    expect(hostMatches('b.com', 'b.com')).toBe(true);
  });
});

describe('request log', () => {
  const T0 = 1_000_000;
  const entry = (id: string, dt: number, url: string, outcome: LogEntry['outcome'], type: LogEntry['type'] = 'script'): LogEntry => ({
    id,
    t: T0 + dt,
    url,
    type,
    method: 'GET',
    frameId: 0,
    outcome,
    initiator: 'news.example',
  });
  const RULES: Record<string, Rule> = {
    'ads:1': { id: 1, action: { type: 'block' }, condition: { requestDomains: ['ads.com', 'doubleclick.net'] } },
    'ads:2': { id: 2, action: { type: 'block' }, condition: { urlFilter: '/banner/' } },
    'ads:3': { id: 3, action: { type: 'redirect' }, condition: { urlFilter: '||gtm.com/gtag.js' } },
    'ads:4': { id: 4, action: { type: 'allow' }, condition: { urlFilter: '||ok.com^' } },
  };
  const ruleOf = (m: RuleMatch) => RULES[`ads:${m.ruleId}`];
  const match = (ruleId: number, dt: number): RuleMatch => ({ rulesetId: 'ads', ruleId, timeStamp: T0 + dt });

  it('pairs each block with the rule that matches its URL', () => {
    const log = newTabLog(1, 'https://news.example/', T0);
    upsertEntry(log, entry('1', 0, 'https://news.example/', 'allowed', 'main_frame'));
    upsertEntry(log, entry('2', 10, 'https://x.com/banner/1.gif', 'blocked', 'image'));
    upsertEntry(log, entry('3', 11, 'https://px.doubleclick.net/p', 'blocked', 'image'));
    upsertEntry(log, entry('4', 12, 'https://gtm.com/gtag.js', 'redirected'));
    upsertEntry(log, entry('5', 13, 'https://ok.com/lib.js', 'allowed'));
    // Matches arrive in a different order than the requests.
    const n = attribute(log, [match(1, 11), match(2, 11), match(3, 12), match(4, 13)], ruleOf);
    expect(n).toBe(4);
    const rule = (id: string) => log.entries.find((e) => e.id === id)!.rule;
    expect(rule('1')).toBeUndefined();
    expect(rule('2')).toMatchObject({ ruleId: 2 });
    expect(rule('3')).toMatchObject({ ruleId: 1, domain: 'doubleclick.net' });
    expect(rule('4')).toMatchObject({ ruleId: 3 });
    expect(rule('5')).toMatchObject({ ruleId: 4 });
    expect(summarize(log.entries)).toEqual({ total: 5, blocked: 2, redirected: 1, allowed: 2, excepted: 1 });
  });

  it('uses each match once and keeps earlier pairings across passes', () => {
    const log = newTabLog(1, 'https://news.example/', T0);
    upsertEntry(log, entry('a', 10, 'https://ads.com/1', 'blocked'));
    attribute(log, [match(1, 10)], ruleOf);
    upsertEntry(log, entry('b', 20, 'https://ads.com/2', 'blocked'));
    attribute(log, [match(1, 10), match(1, 20)], ruleOf);
    expect(log.entries.map((e) => e.rule?.at)).toEqual([T0 + 10, T0 + 20]);
  });

  it('names every request that one rule blocks in the same millisecond', () => {
    const log = newTabLog(1, 'https://news.example/', T0);
    upsertEntry(log, entry('a', 10, 'https://ads.com/1', 'failed'));
    attribute(log, [match(1, 10)], ruleOf);
    upsertEntry(log, entry('b', 10, 'https://ads.com/2', 'failed'));
    upsertEntry(log, entry('c', 10, 'https://ads.com/3', 'failed'));
    attribute(log, [match(1, 10), match(1, 10)], ruleOf);
    expect(log.entries.map((e) => e.outcome)).toEqual(['blocked', 'blocked', 'failed']);
  });

  it('names the block rule of a request that got a resource instead (Firefox)', () => {
    const log = newTabLog(1, 'https://news.example/', T0);
    upsertEntry(log, entry('a', 10, 'https://ads.com/x', 'redirected'));
    upsertEntry(log, entry('b', 10, 'https://site.org/x', 'redirected'));
    attribute(log, [match(1, 10), match(2, 10)], ruleOf);
    expect(log.entries.map((e) => [e.outcome, e.rule?.ruleId])).toEqual([['redirected', 1], ['redirected', undefined]]);
  });

  it('falls back to the closest match in time for blocks it cannot confirm', () => {
    const log = newTabLog(1, 'https://news.example/', T0);
    upsertEntry(log, entry('a', 10, 'https://unknown.org/x', 'blocked'));
    upsertEntry(log, entry('b', 10, 'https://unknown.org/y', 'allowed'));
    attribute(log, [match(2, 12)], ruleOf);
    expect(log.entries[0]!.rule).toMatchObject({ ruleId: 2, approximate: true });
    expect(log.entries[1]!.rule).toBeUndefined();
  });

  it('turns failures into blocks only when a block rule matches (Firefox)', () => {
    const log = newTabLog(1, 'https://news.example/', T0);
    upsertEntry(log, entry('a', 10, 'https://ads.com/x', 'failed'));
    upsertEntry(log, entry('b', 10, 'https://site.org/x', 'failed'));
    attribute(log, [match(1, 10), match(2, 10)], ruleOf);
    expect(log.entries.map((e) => e.outcome)).toEqual(['blocked', 'failed']);
  });

  it('ignores matches outside the time window and old entries', () => {
    const log = newTabLog(1, 'https://news.example/', T0);
    upsertEntry(log, entry('a', 0, 'https://ads.com/x', 'blocked'));
    expect(attribute(log, [match(1, 60_000)], ruleOf)).toBe(0);
    expect(attribute(log, [match(1, 0)], ruleOf, T0 + 1)).toBe(0);
  });

  it('keeps final outcomes and caps the log size', () => {
    const log = newTabLog(1, 'https://news.example/', T0);
    upsertEntry(log, entry('a', 0, 'https://ads.com/x', 'redirected'));
    upsertEntry(log, entry('a', 50, 'https://ads.com/x', 'allowed'));
    expect(log.entries).toHaveLength(1);
    expect(log.entries[0]).toMatchObject({ outcome: 'redirected', t: T0 });
    for (let i = 0; i < MAX_ENTRIES + 5; i++) upsertEntry(log, entry(`n${i}`, i, `https://x.com/${i}`, 'allowed'));
    expect(log.entries).toHaveLength(MAX_ENTRIES);
    expect(log.dropped).toBe(6);
  });

  it('confirms CNAME blocks against the canonical host (Firefox)', () => {
    const log = newTabLog(1, 'https://news.example/', T0);
    upsertEntry(log, entry('a', 10, 'https://metrics.news.example/p?x=1', 'failed'));
    attribute(log, [{ ...match(1, 10), cname: 'news.doubleclick.net' }], ruleOf);
    expect(log.entries[0]).toMatchObject({ outcome: 'blocked', rule: { ruleId: 1, domain: 'doubleclick.net', cname: 'news.doubleclick.net' } });
    expect(log.entries[0]!.rule?.approximate).toBeUndefined();
  });

  it('renders the source filter of merged rules for the matched domain', () => {
    expect(filterText('||{host}^$third-party', { rulesetId: 'x', ruleId: 1, at: 0, domain: 'ads.com' })).toBe('||ads.com^$third-party');
    expect(filterText('/banner/', { rulesetId: 'x', ruleId: 2, at: 0 })).toBe('/banner/');
    expect(filterText('', { rulesetId: 'x', ruleId: 2, at: 0 })).toBeUndefined();
  });
});

describe('mergeDomainRules sources', () => {
  it('keeps sources and builds a template for merged rules', () => {
    const rule = (urlFilter: string, source: string, type = 'block') => ({
      id: 0,
      priority: 1,
      action: { type },
      condition: { urlFilter, domainType: 'thirdParty' },
      source,
    });
    const out = mergeDomainRules([
      rule('||a.com^', '||a.com^$third-party'),
      rule('||b.com^', '||b.com^$3p'),
      rule('||c.com^', '@@||c.com^$third-party', 'allow'),
      rule('||d.com/x', '||d.com/x$third-party'),
    ]);
    expect(out.find((r) => r.condition.requestDomains)?.source).toBe('||{host}^$third-party');
    expect(out.find((r) => r.condition.urlFilter === '||c.com^')?.source).toBe('@@||c.com^$third-party');
    expect(out.find((r) => r.condition.urlFilter === '||d.com/x')?.source).toBe('||d.com/x$third-party');
  });
});

describe('request log relay (Firefox DevTools panel)', () => {
  const ID = 'velum@velum.dev';
  const BASE = 'moz-extension://abc/';

  it('accepts only well-formed log messages', () => {
    expect(isLogRelayMessage({ type: 'log:tabs' })).toBe(true);
    expect(isLogRelayMessage({ type: 'log:read', tabId: 7 })).toBe(true);
    expect(isLogRelayMessage({ type: 'log:activity', tabId: 0 })).toBe(true);
    expect(isLogRelayMessage({ type: 'log:dashboard', tabId: 3 })).toBe(true);
    expect(isLogRelayMessage({ type: 'log:read' })).toBe(false);
    expect(isLogRelayMessage({ type: 'log:read', tabId: '7' })).toBe(false);
    expect(isLogRelayMessage({ type: 'log:read', tabId: -1 })).toBe(false);
    expect(isLogRelayMessage({ type: 'log:read', tabId: 1.5 })).toBe(false);
    expect(isLogRelayMessage({ type: 'log:write', tabId: 1 })).toBe(false);
    expect(isLogRelayMessage(null)).toBe(false);
    expect(isLogRelayMessage('log:tabs')).toBe(false);
  });

  it('trusts only Velum’s own pages', () => {
    expect(fromExtensionPage({ id: ID, url: `${BASE}devtools-panel.html` }, ID, BASE)).toBe(true);
    // A content script carries the web page's address.
    expect(fromExtensionPage({ id: ID, url: 'https://example.com/' }, ID, BASE)).toBe(false);
    expect(fromExtensionPage({ id: 'other@ext', url: `${BASE}devtools-panel.html` }, ID, BASE)).toBe(false);
    expect(fromExtensionPage({ id: ID }, ID, BASE)).toBe(false);
    expect(fromExtensionPage(undefined, ID, BASE)).toBe(false);
  });

  it('picks the tabs whose log changed', () => {
    expect(changedLogTabs({ 'log:4': {}, 'nav:4': 1, 'log:12': undefined, 'hint:4': {} })).toEqual([4, 12]);
    expect(changedLogTabs({ 'log:4': {}, 'consent:4': {}, 'consent:7': {} })).toEqual([4, 7]);
    expect(changedLogTabs({ 'nav:4': 1 })).toEqual([]);
  });
});
