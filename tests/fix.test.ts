import { describe, expect, it } from 'vitest';
import { answer, collectSuspects, isTesting, startFix, testPlan, type FixState, type Suspect } from '../src/engine/fix-core';
import { newTabLog, upsertEntry, type LogEntry } from '../src/engine/request-log-core';
import { siteExceptionRules, SITE_EXCEPTION_RULE_BASE, USER_PRIORITY } from '../src/engine/dnr';
import { hasExceptions, isDefaultSite, noAutoRejectHosts, noCosmeticHosts, noScriptletHosts } from '../src/storage/settings';

const req = (host: string): Suspect => ({ kind: 'requests', host, count: 1, rulesets: [] });

/** Runs the flow against a page that works whenever `culprits` are all off. */
function run(suspects: Suspect[], culprits: number[]): FixState {
  let s = startFix(1, 'site.com', suspects, 0);
  for (let i = 0; i < 20 && isTesting(s); i++) {
    const off = s.phase === 'baseline' ? suspects.map((_, j) => j) : s.testing;
    s = answer(s, culprits.length > 0 && culprits.every((c) => off.includes(c)));
  }
  return s;
}

describe('fix this site', () => {
  it('collects blocked hosts by count, then element hiding, scriptlets and auto-reject', () => {
    const log = newTabLog(1, 'https://site.com/', 0);
    const e = (id: string, url: string, outcome: LogEntry['outcome']): LogEntry => ({
      id, t: 0, url, type: 'script', method: 'GET', frameId: 0, outcome,
      ...(outcome !== 'allowed' ? { rule: { rulesetId: 'ads-easylist', ruleId: 1, at: 0 } } : {}),
    });
    upsertEntry(log, e('1', 'https://a.com/1', 'blocked'));
    upsertEntry(log, e('2', 'https://b.com/1', 'blocked'));
    upsertEntry(log, e('3', 'https://b.com/2', 'redirected'));
    upsertEntry(log, e('4', 'https://site.com/app.js', 'allowed'));
    expect(collectSuspects(log)).toEqual([
      // One rule per distinct list rule, kept for reports.
      { kind: 'requests', host: 'b.com', count: 2, rulesets: ['ads-easylist'], rules: [{ rulesetId: 'ads-easylist', ruleId: 1, at: 0 }] },
      { kind: 'requests', host: 'a.com', count: 1, rulesets: ['ads-easylist'], rules: [{ rulesetId: 'ads-easylist', ruleId: 1, at: 0 }] },
      { kind: 'cosmetics' },
      { kind: 'scriptlets' },
      { kind: 'autoReject' },
    ]);
    expect(collectSuspects(null)).toEqual([{ kind: 'cosmetics' }, { kind: 'scriptlets' }, { kind: 'autoReject' }]);
  });

  it('finds any single culprit among many suspects in few tests', () => {
    const suspects = [
      ...Array.from({ length: 10 }, (_, i) => req(`h${i}.com`)),
      { kind: 'cosmetics' as const },
      { kind: 'scriptlets' as const },
      { kind: 'autoReject' as const },
    ];
    for (let c = 0; c < suspects.length; c++) {
      const s = run(suspects, [c]);
      expect(s.phase).toBe('found');
      expect(s.culprit).toBe(c);
      expect(s.step).toBeLessThanOrEqual(1 + Math.ceil(Math.log2(suspects.length)) + 1);
    }
  });

  it('reports when Velum is not the cause, or no single cause explains it', () => {
    const suspects = [req('a.com'), req('b.com'), { kind: 'cosmetics' as const }];
    expect(run(suspects, []).phase).toBe('not-velum');
    expect(run(suspects, [0, 2]).phase).toBe('unclear');
  });

  it('plans what each test switches off', () => {
    let s = startFix(1, 'site.com', [req('a.com'), req('b.com'), { kind: 'cosmetics' }, { kind: 'scriptlets' }], 0);
    expect(testPlan(s)).toEqual({ all: true, hosts: [], cosmetics: true, scriptlets: true, autoReject: true });
    s = answer(s, true);
    expect(s.phase).toBe('bisect');
    expect(testPlan(s)).toEqual({ all: false, hosts: ['a.com', 'b.com'], cosmetics: false, scriptlets: false, autoReject: false });
    s = answer(s, false);
    expect(testPlan(s)).toEqual({ all: false, hosts: [], cosmetics: true, scriptlets: false, autoReject: false });
    s = answer(s, true);
    // Found by elimination with exactly this suspect off: no separate confirmation.
    expect(s).toMatchObject({ phase: 'found', culprit: 2 });
    // The culprit stays off until the user decides.
    expect(testPlan(s).cosmetics).toBe(true);
    expect(answer(s, false)).toBe(s);
  });
});

describe('site exceptions', () => {
  it('builds one high-priority allow rule per site', () => {
    const rules = siteExceptionRules({ 'b.org': ['cdn.x.com', 'a.com'], 'a.org': ['t.com'], 'c.org': [] });
    expect(rules).toEqual([
      { id: SITE_EXCEPTION_RULE_BASE, priority: USER_PRIORITY, action: { type: 'allow' }, condition: { requestDomains: ['t.com'], initiatorDomains: ['a.org'] } },
      { id: SITE_EXCEPTION_RULE_BASE + 1, priority: USER_PRIORITY, action: { type: 'allow' }, condition: { requestDomains: ['a.com', 'cdn.x.com'], initiatorDomains: ['b.org'] } },
    ]);
  });

  it('derives cosmetic and scriptlet exclusions from site settings', () => {
    const sites = {
      'paused.com': { enabled: false },
      'nocss.com': { enabled: true, cosmetics: false as const },
      'nojs.com': { enabled: true, scriptlets: false as const },
      'allow.com': { enabled: true, allow: ['x.com'] },
    };
    expect(noCosmeticHosts(sites)).toEqual(['nocss.com', 'paused.com']);
    expect(noScriptletHosts(sites)).toEqual(['nojs.com', 'paused.com']);
    expect(hasExceptions(sites['allow.com'])).toBe(true);
    expect(hasExceptions(sites['paused.com'])).toBe(false);
    expect(isDefaultSite({ enabled: true, allow: [] })).toBe(true);
  });

  it('treats auto-reject switched off on a site as an exception', () => {
    const sites = { 'paused.com': { enabled: false }, 'cmp.com': { enabled: true, autoReject: false as const } };
    expect(noAutoRejectHosts(sites)).toEqual(['cmp.com', 'paused.com']);
    expect(hasExceptions(sites['cmp.com'])).toBe(true);
    expect(isDefaultSite(sites['cmp.com'])).toBe(false);
  });
});
