import { describe, expect, it } from 'vitest';
import { RE2 } from '@adguard/re2-wasm';
import { blockedHosts, httpHostname, isThreatMessage, matchesHost } from '../src/engine/threats-core';
import { isThreatBypassRule, isThreatRule, SECURITY_RULESETS, THREAT_RULE_BASE, threatRules } from '../src/engine/threats';
import { USER_PRIORITY } from '../src/engine/dnr';

const PAGE = 'chrome-extension://velum/warning.html';

describe('dangerous hosts from security rulesets', () => {
  it('takes hosts blocked outright, and nothing narrower', () => {
    const rules = [
      { id: 1, action: { type: 'block' }, condition: { requestDomains: ['evil.example', 'Phish.Example'] } },
      { id: 2, action: { type: 'block' }, condition: { urlFilter: '||1.2.3.4^' } },
      { id: 3, action: { type: 'block' }, condition: { urlFilter: '||bad.example^' } },
      // A path, a resource type or an exception does not make the whole site dangerous.
      { id: 4, action: { type: 'block' }, condition: { urlFilter: '||github.com/evil/repo^' } },
      { id: 5, action: { type: 'block' }, condition: { urlFilter: '||cdn.example^', resourceTypes: ['script'] } },
      { id: 6, action: { type: 'allow' }, condition: { requestDomains: ['good.example'] } },
      { id: 7, action: { type: 'block' }, condition: { urlFilter: '||*.wild.example^' } },
    ];
    expect(blockedHosts(rules)).toEqual(['1.2.3.4', 'bad.example', 'evil.example', 'phish.example']);
  });

  it('takes hosts whose pages are blocked, unless the list makes exceptions on them', () => {
    const rules = [
      { id: 1, action: { type: 'block' }, condition: { requestDomains: ['scam.example', '1.2.3.4'], resourceTypes: ['main_frame'] } },
      { id: 2, action: { type: 'block' }, condition: { urlFilter: '||fake.example^', resourceTypes: ['main_frame', 'sub_frame', 'script'] } },
      { id: 3, action: { type: 'block' }, condition: { requestDomains: ['links.example', 'shop.example'], resourceTypes: ['main_frame'] } },
      { id: 4, action: { type: 'allow' }, condition: { urlFilter: '||app.links.example/open', resourceTypes: ['main_frame'] } },
      { id: 5, action: { type: 'allowAllRequests' }, condition: { requestDomains: ['shop.example'], resourceTypes: ['main_frame'] } },
      { id: 6, action: { type: 'block' }, condition: { urlFilter: '||ads.example^', resourceTypes: ['main_frame'], initiatorDomains: ['a.example'] } },
      { id: 7, action: { type: 'block' }, condition: { urlFilter: '||frame.example^', resourceTypes: ['sub_frame'] } },
    ];
    expect(blockedHosts(rules)).toEqual(['1.2.3.4', 'fake.example', 'scam.example']);
  });

  it('matches a host and its subdomains, as requestDomains does', () => {
    const hosts = new Set(['evil.example', '1.2.3.4']);
    expect(matchesHost('evil.example', hosts)).toBe('evil.example');
    expect(matchesHost('login.EVIL.example', hosts)).toBe('evil.example');
    expect(matchesHost('1.2.3.4', hosts)).toBe('1.2.3.4');
    expect(matchesHost('notevil.example', hosts)).toBeNull();
    expect(matchesHost('example', hosts)).toBeNull();
  });

  it('reads only http(s) addresses', () => {
    expect(httpHostname('https://evil.example/login?x=1')).toBe('evil.example');
    expect(httpHostname('javascript:alert(1)')).toBeNull();
    expect(httpHostname('not a url')).toBeNull();
    expect(isThreatMessage({ type: 'threat:proceed', url: 'https://a.example/' })).toBe(true);
    expect(isThreatMessage({ type: 'threat:proceed' })).toBe(false);
    expect(isThreatMessage({ type: 'zap:add', url: 'x' })).toBe(false);
  });

  it('covers every security list in the catalogue', () => {
    expect(SECURITY_RULESETS).toEqual(['security-urlhaus', 'security-phishing', 'security-ubo-badware']);
  });
});

describe('warning rules', () => {
  it('send top-level navigations to the warning page with the whole address', () => {
    const [rule] = threatRules(['evil.example'], PAGE);
    expect(rule).toEqual({
      id: THREAT_RULE_BASE,
      priority: USER_PRIORITY - 1,
      action: { type: 'redirect', redirect: { regexSubstitution: `${PAGE}#\\0` } },
      condition: { regexFilter: '^https?://.*', requestDomains: ['evil.example'], resourceTypes: ['main_frame'] },
    });
    // What Chrome does with the substitution: the full match goes after the fragment marker.
    const url = 'https://login.evil.example/a?b=c';
    const re = new RE2(rule!.condition.regexFilter!, 'u', 1979);
    expect(url.replace(re as unknown as RegExp, `${PAGE}#$&`)).toBe(`${PAGE}#${url}`);
  });

  it('splits many hosts over several rules within their id range', () => {
    const hosts = Array.from({ length: 12_001 }, (_, i) => `h${i}.example`);
    const rules = threatRules(hosts, PAGE);
    expect(rules.map((r) => r.id)).toEqual([50, 51, 52]);
    expect(rules.flatMap((r) => r.condition.requestDomains)).toEqual(hosts);
    expect(rules.every((r) => isThreatRule(r.id))).toBe(true);
    expect(threatRules([], PAGE)).toEqual([]);
    expect(() => threatRules(Array.from({ length: 50_001 }, (_, i) => `h${i}.example`), PAGE)).toThrow();
  });

  it('keeps “Continue anyway” rules apart from “Fix this site” tests', () => {
    expect(isThreatBypassRule(2 ** 31 - 1)).toBe(true);
    expect(isThreatBypassRule(637_625_431)).toBe(false);
  });
});
