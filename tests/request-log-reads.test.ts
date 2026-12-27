import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TabLog } from '@/src/engine/request-log-core';

type Fn = (...args: never[]) => unknown;
interface Match {
  rule: { rulesetId: string; ruleId: number };
  tabId: number;
  timeStamp: number;
}

/** Chromium as the request log sees it, with the browser's limit on `getMatchedRules`. */
const fake = vi.hoisted(() => {
  const event = () => {
    const fns: Fn[] = [];
    return { fns, addListener: (fn: Fn) => void fns.push(fn), fire: (...a: unknown[]) => fns.forEach((fn) => fn(...(a as never[]))) };
  };
  const area = () => {
    const a = {
      data: {} as Record<string, unknown>,
      async get(keys: string | null) {
        return structuredClone(keys === null ? a.data : keys in a.data ? { [keys]: a.data[keys] } : {});
      },
      async set(items: Record<string, unknown>) {
        Object.assign(a.data, structuredClone(items));
      },
      async remove(keys: string | string[]) {
        for (const k of [keys].flat()) delete a.data[k];
      },
    };
    return a;
  };
  const state = { dynamic: [] as unknown[], matches: [] as Match[], calls: [] as number[], refused: 0, tabs: [1, 2], private: [] as number[] };
  const chrome = {
    runtime: { id: 'velum', getURL: (p: string) => p, onMessage: event() },
    storage: { local: area(), session: area(), managed: area(), onChanged: event() },
    webRequest: { onBeforeRequest: event(), onCompleted: event(), onBeforeRedirect: event(), onErrorOccurred: event() },
    tabs: { onRemoved: event(), query: async () => state.tabs.map((id) => ({ id })), get: async (id: number) => ({ id, incognito: state.private.includes(id) }) },
    alarms: { onAlarm: event(), create: async () => {} },
    declarativeNetRequest: {
      getDynamicRules: async () => structuredClone(state.dynamic),
      getSessionRules: async () => [],
      async getMatchedRules() {
        const now = Date.now();
        if (state.calls.filter((t) => t > now - 600_000).length >= 20) {
          state.refused++;
          throw new Error('This request exceeds the MAX_GETMATCHEDRULES_CALLS_PER_INTERVAL quota.');
        }
        state.calls.push(now);
        return { rulesMatchedInfo: structuredClone(state.matches) };
      },
    },
  };
  (globalThis as { chrome?: unknown }).chrome = chrome;
  return { chrome, state };
});
vi.mock('wxt/browser', () => ({ browser: fake.chrome }));
// The Chromium build, whatever the test environment sets.
vi.mock('@/src/engine/net', () => ({ USES_WEBREQUEST: false, net: () => fake.chrome.declarativeNetRequest }));
vi.stubGlobal('fetch', async () => ({
  json: async () => [{ id: 1, action: { type: 'block' }, condition: { urlFilter: '||tracker.test^' } }, { id: 2, action: { type: 'block' }, condition: { urlFilter: '||ads.test^' } }],
}));

const { chrome, state } = fake;
let nextId = 0;
const request = (tabId: number, url: string, type: string) => ({
  requestId: String(++nextId), url, tabId, frameId: 0, type, method: 'GET', timeStamp: Date.now(), initiator: 'https://site.test',
});
/** Opens a page with one request blocked by an easyprivacy rule (or by another extension). */
function visit(tabId: number, page: string, by: 'velum' | 'other' = 'velum') {
  for (const m of state.matches) if (m.tabId === tabId) m.tabId = -1;
  const doc = request(tabId, page, 'main_frame');
  chrome.webRequest.onBeforeRequest.fire(doc);
  chrome.webRequest.onCompleted.fire(doc);
  const req = request(tabId, 'https://tracker.test/t.js', 'script');
  chrome.webRequest.onBeforeRequest.fire(req);
  chrome.webRequest.onErrorOccurred.fire({ ...req, error: 'net::ERR_BLOCKED_BY_CLIENT' });
  if (by === 'velum') state.matches.push({ rule: { rulesetId: 'trackers-easyprivacy', ruleId: 1 }, tabId, timeStamp: req.timeStamp });
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const lifetime = () => chrome.storage.local.data.stats as { lifetimeBlocked: number; lifetimeTrackers: number } | undefined;
const blockOf = (tabId: number) =>
  (chrome.storage.session.data[`log:${tabId}`] as TabLog).entries.find((e) => e.outcome === 'blocked');

/** A new background: fresh module state, same browser. */
async function startBackground() {
  for (const e of [...Object.values(chrome.webRequest), chrome.tabs.onRemoved, chrome.alarms.onAlarm]) e.fns.length = 0;
  vi.resetModules();
  (await import('@/src/engine/request-log')).startRequestLog();
  await pass(0);
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: 1_800_000_000_000 });
  chrome.storage.local.data = {};
  chrome.storage.session.data = {};
  Object.assign(state, { dynamic: [], matches: [], calls: [], refused: 0, private: [] });
  await startBackground();
});

describe('request log on Chromium', () => {
  it('names the rule behind a block soon after the page loads', async () => {
    visit(1, 'https://site.test/');
    await pass(3000);
    expect(blockOf(1)?.rule?.rulesetId).toBe('trackers-easyprivacy');
  });

  it('stays within the browser’s limit and counts every block over many pages', async () => {
    for (let i = 0; i < 60; i++) {
      visit(1 + (i % 2), `https://site.test/${i}`);
      await pass(10_000);
    }
    expect(state.refused).toBe(0);
    await pass(70_000);
    // Every page but the two still open.
    expect(lifetime()).toMatchObject({ lifetimeBlocked: 58, lifetimeTrackers: 58 });
    expect(blockOf(1)?.rule).toBeDefined();
    expect(blockOf(2)?.rule).toBeDefined();
  });

  it('counts the last page of a tab that is closed', async () => {
    visit(1, 'https://site.test/');
    await pass(3000);
    chrome.tabs.onRemoved.fire(1);
    await pass(100);
    expect(lifetime()?.lifetimeBlocked).toBe(1);
    expect(chrome.storage.session.data['log:1']).toBeUndefined();
  });

  it('writes nothing about a private window to disk', async () => {
    state.private = [1];
    visit(1, 'https://site.test/');
    await pass(3000);
    // The log itself works as usual, in memory.
    expect(blockOf(1)?.rule?.rulesetId).toBe('trackers-easyprivacy');
    chrome.tabs.onRemoved.fire(1);
    await pass(10_000);
    expect(chrome.storage.local.data).toEqual({});
    expect(JSON.stringify(chrome.storage.session.data)).not.toContain('site.test');
    // A tab next to it still counts, in the counters and the privacy report.
    visit(2, 'https://site.test/');
    await pass(3000);
    chrome.tabs.onRemoved.fire(2);
    await pass(10_000);
    expect(lifetime()?.lifetimeBlocked).toBe(1);
    expect(JSON.stringify(chrome.storage.local.data.insights)).toContain('tracker.test');
  });

  it('names a block whose match the browser filed under the page before', async () => {
    visit(1, 'https://site.test/');
    state.matches.at(-1)!.tabId = -1;
    await pass(3000);
    expect(blockOf(1)?.rule?.rulesetId).toBe('trackers-easyprivacy');
    expect(blockOf(1)?.foreign).toBeUndefined();
  });

  it('does not explain another extension’s block with a stray match that does not fit', async () => {
    visit(1, 'https://site.test/', 'other');
    state.matches.push({ rule: { rulesetId: 'ads-easylist', ruleId: 2 }, tabId: -1, timeStamp: Date.now() });
    await pass(3000);
    expect(blockOf(1)?.rule).toBeUndefined();
    expect(blockOf(1)?.foreign).toBe(true);
  });

  it('knows a rule added just after an earlier read', async () => {
    const rule = (id: number, urlFilter: string) => ({ id, action: { type: 'block' }, condition: { urlFilter } });
    const dynamic = () => Object.assign(state.matches.at(-1)!, { rule: { rulesetId: '_dynamic', ruleId: 1000 + state.dynamic.length - 1 } });
    state.dynamic = [rule(1000, '||tracker.test^')];
    visit(1, 'https://site.test/');
    dynamic();
    await pass(1000);
    state.dynamic.push(rule(1001, '||tracker.test^'));
    visit(1, 'https://site.test/next');
    dynamic();
    await pass(2500);
    expect(blockOf(1)?.rule?.ruleId).toBe(1001);
  });

  it('does not count what another extension blocked', async () => {
    visit(1, 'https://site.test/', 'other');
    await pass(3000);
    visit(1, 'https://site.test/next');
    await pass(3000);
    chrome.tabs.onRemoved.fire(1);
    await pass(3000);
    expect(lifetime()?.lifetimeBlocked).toBe(1);
  });

  it('keeps to the limit and loses nothing when the background restarts', async () => {
    visit(1, 'https://site.test/');
    visit(1, 'https://site.test/next');
    await pass(450);
    const used = (chrome.storage.session.data.matchReads as { times: number[] }).times.length;
    expect(used).toBeGreaterThan(0);
    await startBackground();
    visit(1, 'https://site.test/third');
    await pass(5000);
    expect(lifetime()?.lifetimeBlocked).toBe(2);
    // The reads made before the restart still count.
    expect((chrome.storage.session.data.matchReads as { times: number[] }).times.length).toBe(used + 1);
  });

  it('names the blocks at once for “Fix this site”, whatever the pace', async () => {
    for (let i = 0; i < 12; i++) {
      visit(1, `https://site.test/${i}`);
      await pass(3000);
    }
    visit(1, 'https://site.test/broken');
    await pass(1000);
    expect(blockOf(1)?.rule).toBeUndefined();
    const { namedLog } = await import('@/src/engine/request-log');
    const log = await namedLog(1);
    expect(log?.entries.find((e) => e.outcome === 'blocked')?.rule?.rulesetId).toBe('trackers-easyprivacy');
    expect(state.refused).toBe(0);
  });

  it('waits and tries again when the browser refuses a read', async () => {
    state.calls = Array.from({ length: 20 }, () => Date.now() - 590_000);
    visit(1, 'https://site.test/');
    await pass(3000);
    expect(state.refused).toBe(1);
    expect(blockOf(1)?.rule).toBeUndefined();
    await pass(60_000);
    expect(blockOf(1)?.rule).toBeDefined();
  });
});
