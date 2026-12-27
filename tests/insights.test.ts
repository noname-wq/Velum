import { describe, expect, it } from 'vitest';
import {
  addBlocks,
  dayKey,
  estimateSavings,
  isInsights,
  KEEP_DAYS,
  lastDays,
  MAX_SITES,
  newInsights,
  ownerIndex,
  siteHash,
  summarizeWeek,
  takeBlocks,
  trackerKey,
  type BlockEvent,
} from '../src/engine/insights-core';
import { newTabLog, type LogEntry } from '../src/engine/request-log-core';
import { siteOf } from '../src/engine/dnr-match';
import { ENTITIES } from '../src/lists/entities';

const NOW = new Date('2026-12-10T15:00:00').getTime();
const at = (date: string) => new Date(`${date}T12:00:00`).getTime();

function entry(url: string, extra: Partial<LogEntry> = {}): LogEntry {
  return {
    id: String(Math.random()),
    t: NOW,
    url,
    type: 'script',
    method: 'GET',
    frameId: 0,
    outcome: 'blocked',
    rule: { rulesetId: 'trackers-easyprivacy', ruleId: 1, at: NOW },
    ...extra,
  };
}

describe('takeBlocks', () => {
  it('takes third-party blocks of ad and tracker lists once', () => {
    const log = newTabLog(1, 'https://www.news.example.co.uk/a', NOW);
    log.entries.push(
      entry('https://www.google-analytics.com/g/collect'),
      entry('https://ads.example/x.js', { outcome: 'redirected', rule: { rulesetId: 'ads-easylist', ruleId: 2, at: NOW } }),
      entry('https://static.example.co.uk/track.js'),
      entry('https://chat.example/w.js', { rule: { rulesetId: 'annoyances-chat', ruleId: 3, at: NOW } }),
      entry('https://malware.example/x', { rule: { rulesetId: 'security-urlhaus', ruleId: 4, at: NOW } }),
      entry('https://mine.example/x', { rule: { rulesetId: 'user-mine', ruleId: 10001, at: NOW, user: true } }),
      entry('https://unattributed.example/x', { rule: undefined }),
      entry('https://loaded.example/x', { outcome: 'allowed', rule: undefined }),
      entry('https://other.example/', { type: 'main_frame' }),
    );
    expect(takeBlocks(log)).toEqual([
      { t: NOW, domain: 'google-analytics.com', site: 'example.co.uk' },
      { t: NOW, domain: 'ads.example', site: 'example.co.uk' },
    ]);
    // Marked, including the first-party block, so a later flush adds nothing.
    expect(log.entries.filter((e) => e.inReport)).toHaveLength(3);
    expect(takeBlocks(log)).toEqual([]);
    // Unattributed blocks are counted once a rule explains them.
    log.entries[6]!.rule = { rulesetId: 'trackers-easyprivacy', ruleId: 5, at: NOW };
    expect(takeBlocks(log).map((e) => e.domain)).toEqual(['unattributed.example']);
  });

  it('files CNAME-cloaked blocks under the tracker they hide', () => {
    const log = newTabLog(1, 'https://www.news.example/', NOW);
    log.entries.push(
      entry('https://metrics.news.example/p', {
        rule: { rulesetId: 'trackers-easyprivacy', ruleId: 1, at: NOW, cname: 'news.tracker.example' },
      }),
    );
    expect(takeBlocks(log).map((e) => e.domain)).toEqual(['tracker.example']);
  });

  it('takes nothing from a private window', () => {
    const log = newTabLog(1, 'https://www.news.example/', NOW);
    log.private = true;
    log.entries.push(entry('https://www.google-analytics.com/g/collect'));
    expect(takeBlocks(log)).toEqual([]);
  });

  it('ignores pages that are not web pages', () => {
    const log = newTabLog(1, 'chrome://newtab/', NOW);
    log.entries.push(entry('https://www.google-analytics.com/g/collect'));
    expect(takeBlocks(log)).toEqual([]);
  });
});

describe('trackerKey', () => {
  it('files hosts under their registrable domain, or the whole host on shared hosting', () => {
    expect(trackerKey('stats.g.doubleclick.net')).toBe('doubleclick.net');
    expect(trackerKey('d1abc.cloudfront.net')).toBe('d1abc.cloudfront.net');
    expect(trackerKey('x.blob.core.windows.net')).toBe('x.blob.core.windows.net');
  });
});

describe('addBlocks', () => {
  const ev = (date: string, domain: string, site: string): BlockEvent => ({ t: at(date), domain, site });

  it('counts requests and distinct sites per domain and day, keeping only hashes', () => {
    const data = addBlocks(
      newInsights(NOW, 'salt'),
      [ev('2026-12-10', 'doubleclick.net', 'a.example'), ev('2026-12-10', 'doubleclick.net', 'a.example'), ev('2026-12-10', 'doubleclick.net', 'b.example')],
      NOW,
    );
    const day = data.days['2026-12-10']!;
    expect(day.blocked).toBe(3);
    expect(day.domains['doubleclick.net']!.n).toBe(3);
    expect(day.domains['doubleclick.net']!.s).toEqual([siteHash('salt', 'a.example'), siteHash('salt', 'b.example')]);
    expect(JSON.stringify(data)).not.toContain('a.example');
  });

  it('caps sites per domain and drops days past KEEP_DAYS', () => {
    const many = Array.from({ length: MAX_SITES + 10 }, (_, i) => ev('2026-12-10', 'x.example', `s${i}.example`));
    const old = lastDays(NOW, KEEP_DAYS + 1)[0]!;
    const data = newInsights(NOW, 'salt');
    data.days[old] = { blocked: 1, domains: {} };
    addBlocks(data, many, NOW);
    expect(data.days['2026-12-10']!.domains['x.example']!.s).toHaveLength(MAX_SITES);
    expect(data.days['2026-12-10']!.domains['x.example']!.n).toBe(MAX_SITES + 10);
    expect(data.days[old]).toBeUndefined();
  });

  it('salts hashes', () => {
    expect(siteHash('a', 'x.example')).not.toBe(siteHash('b', 'x.example'));
    expect(siteHash('a', 'x.example')).toBe(siteHash('a', 'x.example'));
  });
});

describe('days', () => {
  it('uses local dates and lists them oldest first', () => {
    expect(dayKey(NOW)).toBe('2026-12-10');
    expect(lastDays(NOW, 3)).toEqual(['2026-12-08', '2026-12-09', '2026-12-10']);
    expect(lastDays(new Date('2026-03-02T01:00:00').getTime(), 3)).toEqual(['2026-02-28', '2026-03-01', '2026-03-02']);
  });
});

describe('summarizeWeek', () => {
  const entities = [
    { name: 'Google', domains: ['doubleclick.net', 'google-analytics.com'] },
    { name: 'Meta', domains: ['facebook.net'] },
  ];

  it('groups domains by owner and counts distinct sites across days and domains', () => {
    const data = newInsights(at('2026-11-01'), 'salt');
    addBlocks(
      data,
      [
        { t: at('2026-12-10'), domain: 'doubleclick.net', site: 'a.example' },
        { t: at('2026-12-09'), domain: 'google-analytics.com', site: 'a.example' },
        { t: at('2026-12-09'), domain: 'google-analytics.com', site: 'b.example' },
        { t: at('2026-12-08'), domain: 'facebook.net', site: 'c.example' },
        { t: at('2026-12-08'), domain: 'tracker.example', site: 'c.example' },
        // The week before.
        { t: at('2026-12-01'), domain: 'facebook.net', site: 'd.example' },
        { t: at('2026-12-03'), domain: 'facebook.net', site: 'd.example' },
      ],
      NOW,
    );
    const week = summarizeWeek(data, entities, NOW);
    expect(week.days.map((d) => d.date)).toEqual(lastDays(NOW, 7));
    expect(week.blocked).toBe(5);
    expect(week.previousBlocked).toBe(2);
    expect(week.sites).toBe(3);
    expect(week.companies).toEqual([
      { name: 'Google', known: true, domains: ['google-analytics.com', 'doubleclick.net'], requests: 3, sites: 2 },
      { name: 'Meta', known: true, domains: ['facebook.net'], requests: 1, sites: 1 },
      { name: 'tracker.example', known: false, domains: ['tracker.example'], requests: 1, sites: 1 },
    ]);
    expect(week.savedMb).toBeCloseTo(estimateSavings(5).mb);
  });

  it('has no previous week when recording started this week', () => {
    const data = addBlocks(newInsights(at('2026-12-09'), 'salt'), [{ t: at('2026-12-10'), domain: 'x.example', site: 'a.example' }], NOW);
    expect(summarizeWeek(data, entities, NOW).previousBlocked).toBeNull();
  });

  it('checks stored data', () => {
    expect(isInsights(newInsights(NOW, 's'))).toBe(true);
    expect(isInsights({ v: 2 })).toBe(false);
    expect(isInsights(null)).toBe(false);
  });
});

describe('entity map', () => {
  it('lists registrable domains, each under one company, sorted by name', () => {
    const seen = new Map<string, string>();
    for (const e of ENTITIES) {
      expect(e.domains.length).toBeGreaterThan(0);
      for (const d of e.domains) {
        expect(siteOf(d), `${e.name}: ${d}`).toBe(d);
        expect(trackerKey(d), `${e.name}: ${d} is shared hosting`).toBe(d);
        expect(seen.get(d), `${d} in ${e.name} and ${seen.get(d)}`).toBeUndefined();
        seen.set(d, e.name);
      }
    }
    const names = ENTITIES.map((e) => e.name.toLowerCase());
    expect(names).toEqual([...names].sort());
    expect(new Set(names).size).toBe(names.length);
  });

  it('finds owners of subdomains', () => {
    const owner = ownerIndex(ENTITIES);
    expect(owner('doubleclick.net')).toBe('Google');
    expect(owner('connect.facebook.net')).toBe('Meta');
    expect(owner('unknown.example')).toBeUndefined();
  });
});
