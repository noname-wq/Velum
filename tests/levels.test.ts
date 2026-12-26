import { describe, expect, it } from 'vitest';
import { atLeast, profileScope, withoutHosts, type SiteSettings } from '../src/storage/settings';
import { levelRules, LOCKDOWN_RULE_ID, STRICT_RULE_ID, USER_PRIORITY } from '../src/engine/dnr';
import { CHECK_DOMAINS, LOOPBACK_DOMAINS, STRICT_LOOPBACK_RULE_ID } from '../src/engine/levels-core';
import { inScope } from '../src/engine/host-patterns';
import { overlapHosts } from '../src/engine/scriptlets';

const SITES: Record<string, SiteSettings> = {
  'relaxed.com': { enabled: true, profile: 'relaxed' },
  'strict.com': { enabled: true, profile: 'strict' },
  'locked.org': { enabled: true, profile: 'lockdown' },
  'paused.net': { enabled: false },
};

describe('protection levels', () => {
  it('orders levels', () => {
    expect(atLeast('lockdown', 'strict')).toBe(true);
    expect(atLeast('balanced', 'strict')).toBe(false);
    expect(atLeast('strict', 'strict')).toBe(true);
  });

  it('scopes a level by the default and per-site choices', () => {
    const strict = (p: Parameters<typeof atLeast>[0]) => atLeast(p, 'strict');
    expect(profileScope(SITES, 'balanced', strict)).toEqual({ all: false, hosts: ['locked.org', 'strict.com'] });
    expect(profileScope(SITES, 'strict', strict)).toEqual({ all: true, hosts: ['relaxed.com'] });
    const changesPages = (p: Parameters<typeof atLeast>[0]) => p !== 'relaxed';
    expect(profileScope(SITES, 'relaxed', changesPages)).toEqual({ all: false, hosts: ['locked.org', 'strict.com'] });
  });

  it('removes hosts from either kind of scope', () => {
    expect(withoutHosts({ all: true, hosts: ['a.com'] }, ['b.com', 'a.com'])).toEqual({ all: true, hosts: ['a.com', 'b.com'] });
    expect(withoutHosts({ all: false, hosts: ['a.com', 'b.com'] }, ['b.com'])).toEqual({ all: false, hosts: ['a.com'] });
  });

  it('decides whether a page is in scope, subdomains included', () => {
    expect(inScope('www.a.com', { all: true, hosts: ['a.com'] })).toBe(false);
    expect(inScope('www.b.com', { all: true, hosts: ['a.com'] })).toBe(true);
    expect(inScope('news.a.com', { all: false, hosts: ['a.com'] })).toBe(true);
    expect(inScope('b.com', { all: false, hosts: ['a.com'] })).toBe(false);
  });

  it('builds third-party block rules below user exceptions', () => {
    const rules = levelRules({ strict: { all: true, hosts: ['relaxed.com'] }, lockdown: { all: false, hosts: ['locked.org'] } });
    expect(rules.map((r) => r.id)).toEqual([STRICT_RULE_ID, STRICT_LOOPBACK_RULE_ID, LOCKDOWN_RULE_ID]);
    expect(rules.every((r) => r.priority === USER_PRIORITY - 1 && r.action.type === 'block')).toBe(true);
    expect(rules[0]!.condition).toEqual({
      domainType: 'thirdParty',
      resourceTypes: ['font', 'sub_frame'],
      excludedInitiatorDomains: [...LOOPBACK_DOMAINS, 'relaxed.com'].sort(),
      excludedRequestDomains: [...CHECK_DOMAINS],
    });
    expect(rules[1]!.condition).toEqual({
      domainType: 'thirdParty',
      resourceTypes: ['font', 'sub_frame'],
      initiatorDomains: [...LOOPBACK_DOMAINS].sort(),
      excludedRequestDomains: [...CHECK_DOMAINS, ...LOOPBACK_DOMAINS].sort(),
    });
    expect(rules[2]!.condition).toEqual({
      domainType: 'thirdParty',
      resourceTypes: ['script'],
      initiatorDomains: ['locked.org'],
      excludedRequestDomains: [...CHECK_DOMAINS],
    });
    expect(levelRules({ strict: { all: false, hosts: [] }, lockdown: { all: false, hosts: [] } })).toEqual([]);
  });

  it('limits scriptlets to the sites where both the script and the scope apply', () => {
    const reg = { file: 'x.js', hosts: ['example.com', 'video.org'], entities: [] };
    expect(overlapHosts(reg, ['www.example.com', 'org', 'other.net'])).toEqual(['video.org', 'www.example.com']);
    expect(overlapHosts({ ...reg, hosts: [], all: true }, ['a.com'])).toEqual(['a.com']);
  });
});
