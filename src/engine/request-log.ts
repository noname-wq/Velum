/**
 * Request log recorder (background only).
 *
 * Observes requests through non-blocking `webRequest` events, which see the
 * outcome of DNR rules (`ERR_BLOCKED_BY_CLIENT`, redirects to the extension),
 * then pairs blocks, redirects and exceptions with the matches the browser
 * reports through `declarativeNetRequest.getMatchedRules`.
 *
 * Chromium limits those reads to 20 in 10 minutes, so one read covers every
 * tab and they are paced (`match-reads-core.ts`): a block is logged at once and
 * its rule named with the next read. Pages left before that wait in `logLeaving`
 * (blocks only). Once a page is left and its blocks are named, they are added
 * to the lifetime counters. Firefox's engine has no limit and is read per tab.
 *
 * Logs are kept per tab in `storage.session` (`log:<tabId>`): memory only,
 * never written to disk, cleared when the tab closes or the browser quits.
 */
import { browser } from 'wxt/browser';
import { net, USES_WEBREQUEST } from './net';
import { toResourceType, type Rule } from './dnr-match';
import {
  attribute,
  ATTRIBUTION_TTL_MS,
  awaitsRead,
  clipUrl,
  countBlocks,
  dropOldest,
  isLogKey,
  isOwnBlock,
  logKey,
  markForeign,
  matchesOfPage,
  MATCH_WINDOW_MS,
  needsRule,
  newTabLog,
  READ_TTL_MS,
  upsertEntry,
  wantsRead,
  type LogEntry,
  type Outcome,
  type RuleMatch,
  type TabLog,
} from './request-log-core';
import { canReadNow, canSpare, NO_READS, READ_GAP_MS, readDelay, readStarted, type ReadState } from './match-reads-core';
import { getStats, KEYS } from '../storage/settings';
import { kv } from '../platform/ext';
import { takeBlocks } from './insights-core';
import { noteBlocks } from './insights';
import { isPrivateTab } from './private-tabs';
import { isUpdateRule } from './updates-core';
import { withoutMark } from './url-skip-core';
import { updateRuleOrigins } from './updates-data';
import { isUserRule } from './user-filters-core';
import { userRuleOrigins } from './user-filters-data';

const FLUSH_DELAY_MS = 400;
/**
 * Error Chromium reports for requests blocked by an extension. Firefox reports
 * a generic abort; attribution turns those into blocks when a block rule matches.
 */
const BLOCKED_ERROR = 'net::ERR_BLOCKED_BY_CLIENT';

// ── Rule definitions, for attribution ───────────────────────────────────────
const staticRules = new Map<string, Promise<Map<number, Rule>>>();
let dynamicRules: { at: number; rules: Promise<Map<number, Rule>> } | null = null;

function loadRuleset(rulesetId: string): Promise<Map<number, Rule>> {
  let p = staticRules.get(rulesetId);
  if (!p) {
    p = fetch(browser.runtime.getURL(`/rulesets/${rulesetId}.json` as '/'))
      .then((r) => r.json() as Promise<Rule[]>)
      .then((rules) => new Map(rules.map((r) => [r.id, r])))
      .catch(() => new Map<number, Rule>());
    staticRules.set(rulesetId, p);
  }
  return p;
}

/**
 * Chromium's reads are few and final (`markForeign`), so they never use an old
 * copy: a rule added since would look like another extension's block.
 */
function loadDynamic(): Promise<Map<number, Rule>> {
  if (!USES_WEBREQUEST || !dynamicRules || Date.now() - dynamicRules.at > 5000) {
    const rules = Promise.all([
      net().getDynamicRules(),
      net().getSessionRules(),
    ])
      .then(([d, s]) => new Map([...d, ...s].map((r) => [r.id, r as unknown as Rule])))
      .catch(() => new Map<number, Rule>());
    dynamicRules = { at: Date.now(), rules };
  }
  return dynamicRules.rules;
}

async function resolveRules(matches: RuleMatch[]): Promise<(m: RuleMatch) => Rule | undefined> {
  const dynamic = (m: RuleMatch) => m.update || m.user;
  // A rule added since the copy was taken, such as a filter the user just wrote.
  if (dynamicRules) {
    const known = await dynamicRules.rules;
    if (matches.some((m) => (dynamic(m) || m.rulesetId.startsWith('_')) && !known.has(m.ruleId))) dynamicRules = null;
  }
  const ids = [...new Set(matches.map((m) => (dynamic(m) ? '_dynamic' : m.rulesetId)))];
  const tables = new Map(
    await Promise.all(
      ids.map(async (id) => [id, await (id.startsWith('_') ? loadDynamic() : loadRuleset(id))] as const),
    ),
  );
  return (m) => tables.get(dynamic(m) ? '_dynamic' : m.rulesetId)?.get(m.ruleId);
}

/** Matched rules since `since`, of one tab or of all; null when the browser refuses. */
async function matchedRules(since: number, tabId?: number): Promise<RuleMatch[] | null> {
  try {
    const [{ rulesMatchedInfo }, origins, userOrigins] = await Promise.all([
      net().getMatchedRules({ ...(tabId === undefined ? {} : { tabId }), minTimeStamp: since }),
      updateRuleOrigins(),
      userRuleOrigins(),
    ]);
    return rulesMatchedInfo.map((m): RuleMatch => {
      const dynamic = m.rule.rulesetId === '_dynamic';
      // Filter-update rules are named after the list they came from, the user's after their source.
      const origin = dynamic && isUpdateRule(m.rule.ruleId) ? origins[m.rule.ruleId]?.[0] : undefined;
      const user = dynamic && isUserRule(m.rule.ruleId) ? userOrigins[m.rule.ruleId]?.[0] : undefined;
      // Firefox's engine adds the canonical name of CNAME blocks.
      const cname = (m as { cname?: string }).cname;
      return {
        rulesetId: origin ?? user ?? m.rule.rulesetId,
        ruleId: m.rule.ruleId,
        timeStamp: m.timeStamp,
        tabId: m.tabId,
        ...(origin ? { update: true as const } : user ? { user: true as const } : {}),
        ...(cname ? { cname } : {}),
      };
    });
  } catch {
    return null;
  }
}

// ── Recorder ────────────────────────────────────────────────────────────────
const logs = new Map<number, TabLog>();
const dirty = new Set<number>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let ops: Promise<void> = Promise.resolve();
const run = (op: () => void | Promise<void>) => {
  ops = ops.then(op).catch((err) => console.error('[velum] request log', err));
};

async function logFor(tabId: number): Promise<TabLog | undefined> {
  let log = logs.get(tabId);
  if (!log) {
    const key = logKey(tabId);
    log = (await browser.storage.session.get(key))[key] as TabLog | undefined;
    if (log) logs.set(tabId, log);
  }
  return log;
}

function markDirty(tabId: number) {
  dirty.add(tabId);
  flushTimer ??= setTimeout(() => {
    flushTimer = null;
    run(flush);
  }, FLUSH_DELAY_MS);
}

async function flush() {
  const tabs = [...dirty];
  dirty.clear();
  for (const tabId of tabs) {
    const log = logs.get(tabId);
    if (!log) continue;
    if (USES_WEBREQUEST) {
      const notBefore = Date.now() - ATTRIBUTION_TTL_MS;
      if (log.entries.some((e) => needsRule(e) && e.t >= notBefore)) {
        const matches = await matchedRules(Math.max(log.startedAt, notBefore) - MATCH_WINDOW_MS, tabId);
        if (matches?.length) attribute(log, matches, await resolveRules(matches), notBefore);
      }
      // Blocks attributed to an ad or tracker list go to the privacy report once.
      noteBlocks(takeBlocks(log));
    }
    await save(tabId, log);
  }
  if (!USES_WEBREQUEST) await nameRules();
}

/**
 * A tab's log with its blocks named as far as the browser allows right now, for
 * “Fix this site”: its first reload starts a new log, so later is too late.
 */
export async function namedLog(tabId: number): Promise<TabLog | null> {
  run(async () => {
    await flush();
    if (!USES_WEBREQUEST) await nameRules(true);
  });
  await ops;
  return (await logFor(tabId)) ?? null;
}

async function save(tabId: number, log: TabLog) {
  try {
    await browser.storage.session.set({ [logKey(tabId)]: log });
  } catch {
    // Over the session-storage quota: keep the newest half and retry once.
    dropOldest(log, Math.ceil(log.entries.length / 2));
    await browser.storage.session.set({ [logKey(tabId)]: log }).catch(() => {});
  }
}

// ── Chromium: paced reads of the matched rules ──────────────────────────────
const READS_KEY = 'matchReads';
const LEAVING_KEY = 'logLeaving';
const READ_ALARM = 'velum-match-read';
/** The background may stop after 30 idle seconds; longer waits also get an alarm. */
const ALARM_FROM_MS = 20_000;
/** Pages left with blocks still unnamed; the oldest are settled as they are beyond this. */
const MAX_LEAVING = 50;

let reads: ReadState = NO_READS;
let leaving: TabLog[] = [];
let readTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Reads the matched rules when a request waits for them and the pace allows, or
 * plans that read. `urgent` skips the pace, not the browser's limit.
 */
async function nameRules(urgent = false) {
  const now = Date.now();
  await settleLeft(now);
  const open = [...logs.values()];
  const waiting = [...open, ...leaving].some((log) => log.entries.some((e) => awaitsRead(e, now)));
  if (!waiting && !(canSpare(reads, now) && open.some((log) => log.entries.some((e) => wantsRead(e, reads.covered, now))))) return;
  const delay = urgent && canReadNow(reads, now) ? 0 : readDelay(reads, now);
  if (delay > 0) {
    planRead(delay);
    return;
  }
  reads = readStarted(reads, now);
  await browser.storage.session.set({ [READS_KEY]: reads });
  const matches = await matchedRules(now - READ_TTL_MS - MATCH_WINDOW_MS);
  reads = matches ? { ...reads, covered: now } : { ...reads, retryAt: now + READ_GAP_MS };
  await browser.storage.session.set({ [READS_KEY]: reads });
  if (matches) {
    const ruleOf = await resolveRules(matches);
    const name = (log: TabLog, own: RuleMatch[]) => {
      attribute(log, own, ruleOf, now - READ_TTL_MS);
      markForeign(log, now);
      noteBlocks(takeBlocks(log));
    };
    for (const [tabId, log] of logs) {
      if (!log.entries.some((e) => awaitsRead(e, now) || wantsRead(e, 0, now))) continue;
      name(log, matchesOfPage(log, matches));
      await save(tabId, log);
    }
    // The matches of a page that was left no longer name its tab.
    for (const log of leaving) name(log, matches.filter((m) => m.tabId === log.tabId || m.tabId === -1));
    await settleLeft(now);
  }
  // Requests made during the read, or the retry.
  const after = Date.now();
  if ([...logs.values(), ...leaving].some((log) => log.entries.some((e) => awaitsRead(e, after)))) planRead(readDelay(reads, after));
}

function planRead(delay: number) {
  if (readTimer) clearTimeout(readTimer);
  readTimer = setTimeout(() => {
    readTimer = null;
    run(() => nameRules());
  }, delay);
  if (delay >= ALARM_FROM_MS) void browser.alarms.create(READ_ALARM, { when: Date.now() + Math.max(delay, 30_000) });
}

/** A page was left: its blocks count towards the lifetime counters once their rules are known. */
async function leavePage(log: TabLog) {
  // Counters are kept on disk; pages of private windows leave no trace there.
  if (USES_WEBREQUEST || log.private) return;
  const entries = log.entries.filter(isOwnBlock);
  if (!entries.length && !log.droppedCounts?.total) return;
  leaving.push({ ...log, entries });
  await browser.storage.session.set({ [LEAVING_KEY]: leaving }).catch(() => {});
}

/** Counts the pages in `leaving` that wait for no rule any more. */
async function settleLeft(now: number) {
  const over = leaving.length - MAX_LEAVING;
  const done = leaving.filter((log, i) => i < over || !log.entries.some((e) => awaitsRead(e, now)));
  if (!done.length) return;
  leaving = leaving.filter((log) => !done.includes(log));
  await browser.storage.session.set({ [LEAVING_KEY]: leaving });
  const counts = done.map(countBlocks);
  const sum = (k: 'total' | 'ads' | 'trackers') => counts.reduce((n, c) => n + c[k], 0);
  if (!sum('total')) return;
  const stats = await getStats();
  await kv.set(KEYS.stats, {
    ...stats,
    lifetimeBlocked: stats.lifetimeBlocked + sum('total'),
    lifetimeAds: stats.lifetimeAds + sum('ads'),
    lifetimeTrackers: stats.lifetimeTrackers + sum('trackers'),
  });
}

/** Picks up where a stopped background left off. */
async function restore(all: Record<string, unknown>, open: Set<number | undefined>) {
  reads = (all[READS_KEY] as ReadState | undefined) ?? NO_READS;
  leaving = [...((all[LEAVING_KEY] as TabLog[] | undefined) ?? []), ...leaving];
  for (const [key, value] of Object.entries(all)) {
    if (!isLogKey(key)) continue;
    const tabId = Number(key.slice(4));
    if (!open.has(tabId)) await leavePage(value as TabLog);
    else if (!logs.has(tabId)) logs.set(tabId, value as TabLog);
  }
  await nameRules();
}

interface RequestDetails {
  requestId: string;
  url: string;
  tabId: number;
  frameId: number;
  type: string;
  method: string;
  timeStamp: number;
  initiator?: string;
  /** Firefox */
  originUrl?: string;
  documentUrl?: string;
}

function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).hostname || undefined;
  } catch {
    return undefined;
  }
}

async function startLog(d: RequestDetails): Promise<TabLog> {
  const log = newTabLog(d.tabId, withoutMark(d.url), d.timeStamp);
  if (await isPrivateTab(d.tabId)) log.private = true;
  return log;
}

function record(d: RequestDetails, outcome: Outcome) {
  if (d.tabId < 0) return;
  if (!d.url.startsWith('http') && !d.url.startsWith('ws')) return;
  run(async () => {
    const type = toResourceType(d.type);
    let log = await logFor(d.tabId);
    if (type === 'main_frame' && outcome === 'pending') {
      // A new top-level page starts a new log.
      if (log) await leavePage(log);
      log = await startLog(d);
      logs.set(d.tabId, log);
    }
    if (!log) {
      if (type !== 'main_frame') return;
      log = await startLog(d);
      logs.set(d.tabId, log);
    }
    // Late events for the previous page.
    if (d.timeStamp < log.startedAt && !log.entries.some((e) => e.id === d.requestId)) return;
    const initiator = type === 'main_frame' ? undefined : hostOf(d.initiator ?? d.documentUrl ?? d.originUrl);
    const entry: LogEntry = {
      id: d.requestId,
      t: d.timeStamp,
      url: clipUrl(withoutMark(d.url)),
      type,
      method: d.method,
      frameId: d.frameId,
      outcome,
      ...(initiator ? { initiator } : {}),
    };
    upsertEntry(log, entry);
    markDirty(d.tabId);
  });
}

/** Adds a tab that a `$popup` filter closed to the log of the page that opened it. */
export function logPopup(openerTabId: number, popup: Pick<LogEntry, 'id' | 't' | 'url' | 'initiator' | 'frameId' | 'rule'>): void {
  run(async () => {
    const log = await logFor(openerTabId);
    if (!log) return;
    upsertEntry(log, { ...popup, url: clipUrl(withoutMark(popup.url)), type: 'main_frame', method: 'GET', outcome: 'blocked' });
    markDirty(openerTabId);
  });
}

const FILTER = { urls: ['<all_urls>'] };
const OWN_REDIRECT = /^(?:chrome|moz)-extension:\/\/[^/]+\/redirects\//;

/** Starts recording. Call once from the background entrypoint. */
export function startRequestLog(): void {
  const wr = browser.webRequest;
  wr.onBeforeRequest.addListener((d) => void record(d as RequestDetails, 'pending'), FILTER);
  wr.onCompleted.addListener((d) => void record(d as RequestDetails, 'allowed'), FILTER);
  wr.onBeforeRedirect.addListener((d) => {
    // Server redirects keep the same request id and are not logged on their
    // own; only redirects to bundled resources are Velum's. Those use a
    // per-session extension URL (`use_dynamic_url`), so match the path.
    const target = (d as { redirectUrl?: string }).redirectUrl ?? '';
    if (OWN_REDIRECT.test(target)) record(d as RequestDetails, 'redirected');
  }, FILTER);
  wr.onErrorOccurred.addListener((d) => {
    const error = (d as { error: string }).error;
    record(d as RequestDetails, error === BLOCKED_ERROR ? 'blocked' : 'failed');
  }, FILTER);

  browser.tabs.onRemoved.addListener((tabId) => {
    run(async () => {
      const log = await logFor(tabId);
      if (log) await leavePage(log);
      logs.delete(tabId);
      dirty.delete(tabId);
      await browser.storage.session.remove(logKey(tabId));
      if (!USES_WEBREQUEST) await nameRules();
    });
  });
  if (!USES_WEBREQUEST) {
    browser.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === READ_ALARM) run(() => nameRules());
    });
  }

  // Drop logs of tabs that no longer exist (e.g. after the browser restored a session).
  run(async () => {
    const [all, tabs] = await Promise.all([browser.storage.session.get(null), browser.tabs.query({})]);
    const open = new Set(tabs.map((t) => t.id));
    if (!USES_WEBREQUEST) await restore(all, open);
    const stale = Object.keys(all).filter((k) => isLogKey(k) && !open.has(Number(k.slice(4))));
    if (stale.length) await browser.storage.session.remove(stale);
  });
}
