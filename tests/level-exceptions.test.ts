import { describe, expect, it } from 'vitest';
import { decide, prepareRequest, RuleIndex, type NetRule, type RequestDetails } from '../src/engine/webrequest-core';
import {
  isLoopback,
  levelBlocks,
  levelHost,
  levelOfRule,
  levelRules,
  LOCKDOWN_LOOPBACK_RULE_ID,
  LOCKDOWN_RULE_ID,
  MAX_LEVEL_EXCEPTION_SITES,
  STRICT_LOOPBACK_RULE_ID,
  STRICT_RULE_ID,
  type LevelExceptions,
  type LevelScopes,
} from '../src/engine/levels-core';
import { isLevelOnly } from '../src/engine/fix-core';
import { effectiveSettings, effectiveSites, levelAllowLocked, validatePolicy } from '../src/storage/managed-core';
import { validateSnapshot } from '../src/storage/backup-core';
import { DEFAULT_SETTINGS, hasExceptions, levelExceptions } from '../src/storage/settings';

const EVERYWHERE: LevelScopes = { strict: { all: true, hosts: [] }, lockdown: { all: true, hosts: [] } };

/** What happens to a request with the level rules (and optionally a list) in place. */
function verdict(
  scopes: LevelScopes,
  exceptions: LevelExceptions | undefined,
  d: Partial<RequestDetails> & { url: string; documentUrl: string },
  lists: NetRule[] = [],
) {
  const indexes = [new RuleIndex('_dynamic', levelRules(scopes, exceptions) as NetRule[]), new RuleIndex('list', lists)];
  const w = decide(indexes, prepareRequest({ type: 'sub_frame', tabId: 1, ...d })!, null).winner;
  return w ? `${w.rule.action.type}:${w.rulesetId}:${w.rule.id}` : 'none';
}

describe('loopback origins', () => {
  it('recognises loopback hosts', () => {
    for (const h of ['localhost', 'app.localhost', '127.0.0.1', '127.0.0.2', '127.8.9.10', '[::1]']) expect(isLoopback(h)).toBe(true);
    for (const h of ['localhost.com', '128.0.0.1', 'example.com', '[::2]', '192.168.1.1']) expect(isLoopback(h)).toBe(false);
  });

  it('lists IPv6 hosts in brackets only', () => {
    const domains = levelRules(EVERYWHERE, { everywhere: ['[2001:db8::1]'], sites: { '[::1]': ['[2001:db8::2]'] } }).flatMap((r) => [
      ...(r.condition.initiatorDomains ?? []),
      ...(r.condition.excludedInitiatorDomains ?? []),
      ...(r.condition.requestDomains ?? []),
      ...(r.condition.excludedRequestDomains ?? []),
    ]);
    expect(domains).toContain('[::1]');
    expect(domains).toContain('[2001:db8::1]');
    expect(domains).toContain('[2001:db8::2]');
    expect(domains.filter((d) => d.includes(':') && !d.startsWith('['))).toEqual([]);
  });

  it('never blocks frames, fonts or scripts between local origins', () => {
    expect(verdict(EVERYWHERE, undefined, { url: 'http://127.0.0.2:8080/app', documentUrl: 'http://127.0.0.1:3000/' })).toBe('none');
    expect(verdict(EVERYWHERE, undefined, { url: 'http://api.localhost/x.js', type: 'script', documentUrl: 'http://app.localhost/' })).toBe(
      'none',
    );
    expect(verdict(EVERYWHERE, undefined, { url: 'http://localhost:5173/f.woff2', type: 'font', documentUrl: 'http://[::1]:8000/' })).toBe('none');
  });

  it('still blocks what leaves the machine, and public pages reaching local apps', () => {
    expect(verdict(EVERYWHERE, undefined, { url: 'https://cdn.example/a.js', type: 'script', documentUrl: 'http://127.0.0.1/' })).toBe(
      `block:_dynamic:${LOCKDOWN_LOOPBACK_RULE_ID}`,
    );
    expect(verdict(EVERYWHERE, undefined, { url: 'http://127.0.0.1:9000/', documentUrl: 'https://news.example/' })).toBe(
      `block:_dynamic:${STRICT_RULE_ID}`,
    );
  });

  it('follows the scope: a local site at Balanced gets no level blocks', () => {
    const scopes: LevelScopes = { strict: { all: true, hosts: ['localhost'] }, lockdown: { all: false, hosts: [] } };
    expect(verdict(scopes, undefined, { url: 'https://player.example/', documentUrl: 'http://app.localhost/' })).toBe('none');
    const only: LevelScopes = { strict: { all: false, hosts: ['127.0.0.1'] }, lockdown: { all: false, hosts: [] } };
    expect(verdict(only, undefined, { url: 'https://player.example/', documentUrl: 'http://127.0.0.1/' })).toBe(
      `block:_dynamic:${STRICT_LOOPBACK_RULE_ID}`,
    );
    expect(verdict(only, undefined, { url: 'http://127.0.0.2/', documentUrl: 'http://127.0.0.1/' })).toBe('none');
  });
});

describe('Cloudflare’s check', () => {
  const frame = 'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/g/turnstile/f/av0/rch/x';
  const script = 'https://challenges.cloudflare.com/turnstile/v0/api.js';

  it('gets no level blocks on any page: other sites, sites with their own exceptions, local apps', () => {
    const ex = { everywhere: [], sites: { 'news.example': ['player.example'] } };
    for (const documentUrl of ['https://shop.example/', 'https://news.example/', 'http://127.0.0.1:3000/']) {
      expect(verdict(EVERYWHERE, ex, { url: frame, documentUrl })).toBe('none');
      expect(verdict(EVERYWHERE, ex, { url: script, type: 'script', documentUrl })).toBe('none');
    }
  });

  it('is the only exemption: other Cloudflare hosts and captchas stay blocked, and lists still apply', () => {
    const documentUrl = 'https://shop.example/';
    for (const url of ['https://www.cloudflare.com/', 'https://challenges.cloudflare.com.evil.example/', 'https://www.google.com/recaptcha/api2/anchor', 'https://newassets.hcaptcha.com/captcha/v1/x']) {
      expect(verdict(EVERYWHERE, undefined, { url, documentUrl })).toBe(`block:_dynamic:${STRICT_RULE_ID}`);
    }
    const list: NetRule = { id: 9, priority: 1, action: { type: 'block' }, condition: { requestDomains: ['challenges.cloudflare.com'] } };
    expect(verdict(EVERYWHERE, undefined, { url: frame, documentUrl }, [list])).toBe('block:list:9');
  });
});

describe('level exceptions', () => {
  const listBlock: NetRule = { id: 9, priority: 1, action: { type: 'block' }, condition: { requestDomains: ['tracker.example'] } };

  it('lifts a host everywhere, subdomains included, without lifting list blocks', () => {
    const ex = { everywhere: ['player.example', 'tracker.example'], sites: {} };
    expect(verdict(EVERYWHERE, ex, { url: 'https://www.player.example/embed', documentUrl: 'https://news.example/' })).toBe('none');
    expect(verdict(EVERYWHERE, ex, { url: 'https://tracker.example/f', documentUrl: 'https://news.example/' }, [listBlock])).toBe('block:list:9');
    expect(verdict(EVERYWHERE, ex, { url: 'https://other.example/f', documentUrl: 'https://news.example/' })).toBe(`block:_dynamic:${STRICT_RULE_ID}`);
  });

  it('lifts a host on one site and its subdomains only', () => {
    const ex = { everywhere: [], sites: { 'news.example': ['player.example'] } };
    const rules = levelRules(EVERYWHERE, ex);
    const own = rules.find((r) => r.condition.initiatorDomains?.[0] === 'news.example' && levelOfRule(r.id) === 'strict')!;
    expect(own.id).toBeGreaterThanOrEqual(100);
    expect(verdict(EVERYWHERE, ex, { url: 'https://player.example/', documentUrl: 'https://www.news.example/' })).toBe('none');
    expect(verdict(EVERYWHERE, ex, { url: 'https://ads.example/', documentUrl: 'https://news.example/' })).toBe(`block:_dynamic:${own.id}`);
    expect(verdict(EVERYWHERE, ex, { url: 'https://player.example/', documentUrl: 'https://blog.example/' })).toBe(
      `block:_dynamic:${STRICT_RULE_ID}`,
    );
  });

  it('gives a subdomain site its parent’s exceptions as well as its own', () => {
    const ex = { everywhere: ['fonts.example'], sites: { 'news.example': ['player.example'], 'live.news.example': ['chat.example'] } };
    const page = 'https://live.news.example/';
    for (const url of ['https://player.example/', 'https://chat.example/', 'https://fonts.example/']) {
      expect(verdict(EVERYWHERE, ex, { url, documentUrl: page })).toBe('none');
    }
    expect(verdict(EVERYWHERE, ex, { url: 'https://chat.example/', documentUrl: 'https://news.example/' })).not.toBe('none');
  });

  it('keeps exceptions of sites the level does not cover out of the rules', () => {
    const scopes: LevelScopes = { strict: { all: false, hosts: ['news.example'] }, lockdown: { all: false, hosts: [] } };
    const rules = levelRules(scopes, { everywhere: [], sites: { 'blog.example': ['player.example'], 'news.example': ['player.example'] } });
    expect(rules.map((r) => r.condition.initiatorDomains)).toEqual([['news.example']]);
    expect(rules[0]!.id).toBe(100);
  });

  it('stays within its id range', () => {
    const sites = Object.fromEntries(Array.from({ length: MAX_LEVEL_EXCEPTION_SITES + 10 }, (_, i) => [`s${i}.example`, ['x.example']]));
    const ids = levelRules(EVERYWHERE, { everywhere: [], sites }).map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => levelOfRule(id) !== null)).toBe(true);
    expect(Math.max(...ids)).toBeLessThan(1000);
    expect(levelOfRule(LOCKDOWN_RULE_ID)).toBe('lockdown');
    expect(levelOfRule(4)).toBeNull();
  });

  it('collects them from the settings', () => {
    const sites = { 'a.example': { enabled: true, levelAllow: ['x.example'] }, 'b.example': { enabled: false } };
    expect(levelExceptions(sites, { ...DEFAULT_SETTINGS, levelAllow: ['y.example'] })).toEqual({
      everywhere: ['y.example'],
      sites: { 'a.example': ['x.example'] },
    });
    expect(hasExceptions({ enabled: true, levelAllow: ['x.example'] })).toBe(true);
  });
});

describe('level blocks on a page', () => {
  it('summarises the hosts the level blocked', () => {
    const blocked = (url: string, ruleId: number, rulesetId = '_dynamic') => ({ url, outcome: 'blocked', rule: { rulesetId, ruleId } });
    expect(
      levelBlocks([
        blocked('https://player.example/a', STRICT_RULE_ID),
        blocked('https://player.example/b', LOCKDOWN_RULE_ID),
        blocked('https://cdn.example/c.js', 101),
        blocked('https://ads.example/d', 7, 'ads-easylist'),
        blocked('https://ads.example/e', 100_000),
        { url: 'https://ok.example/', outcome: 'allowed' },
      ]),
    ).toEqual([
      { host: 'player.example', level: 'lockdown', count: 2 },
      { host: 'cdn.example', level: 'strict', count: 1 },
    ]);
  });

  it('reads a typed host', () => {
    expect(levelHost(' Player.Example.com ')).toBe('player.example.com');
    expect(levelHost('https://cdn.example/path?q')).toBe('cdn.example');
    expect(levelHost('127.0.0.2:8080')).toBe('127.0.0.2');
    expect(levelHost('[::1]:3000')).toBe('[::1]');
    expect(levelHost('')).toBeNull();
    expect(levelHost('not a host')).toBeNull();
  });

  it('keeps a Fix this site culprit blocked only by a level as a level exception', () => {
    expect(isLevelOnly({ rulesets: ['level-strict'] })).toBe(true);
    expect(isLevelOnly({ rulesets: ['level-strict', 'ads-easylist'] })).toBe(false);
    expect(isLevelOnly({ rulesets: [] })).toBe(false);
  });
});

describe('level exceptions in backups and policies', () => {
  it('validates them in a snapshot', () => {
    const snap = validateSnapshot({
      settings: { ...DEFAULT_SETTINGS, levelAllow: ['b.example', 'a.example', 'a.example'] },
      sites: { 'news.example': { enabled: true, levelAllow: ['player.example'] } },
    });
    expect(snap.settings.levelAllow).toEqual(['a.example', 'b.example']);
    expect(snap.sites['news.example']).toEqual({ enabled: true, levelAllow: ['player.example'] });
    expect(() => validateSnapshot({ settings: { ...DEFAULT_SETTINGS, levelAllow: ['not a host'] } })).toThrow();
    expect(() => validateSnapshot({ settings: DEFAULT_SETTINGS, sites: { 'a.example': { enabled: true, levelAllow: 'x' } } })).toThrow();
  });

  it('adds a policy’s exceptions to the user’s and locks them', () => {
    const { policy, problems } = validatePolicy({
      levelAllow: ['corp-cdn.example'],
      sites: { 'intranet.example': { levelAllow: ['sso.example'] }, 'bad.example': { levelAllow: ['not a host'] } },
    });
    expect(problems).toEqual(['sites.bad.example']);
    expect(effectiveSettings({ ...DEFAULT_SETTINGS, levelAllow: ['mine.example'] }, policy).levelAllow).toEqual([
      'corp-cdn.example',
      'mine.example',
    ]);
    expect(effectiveSites({ 'intranet.example': { enabled: true, levelAllow: ['mine.example'] } }, policy)['intranet.example']).toEqual({
      enabled: true,
      levelAllow: ['mine.example', 'sso.example'],
    });
    expect(levelAllowLocked(policy, null, 'corp-cdn.example')).toBe(true);
    expect(levelAllowLocked(policy, null, 'mine.example')).toBe(false);
    expect(levelAllowLocked(policy, 'intranet.example', 'sso.example')).toBe(true);
    expect(validatePolicy({ levelAllow: 'x' }).problems).toEqual(['levelAllow']);
  });
});
