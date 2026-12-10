/**
 * Request log recorder (background only).
 *
 * Observes requests through non-blocking `webRequest` events, which see the
 * outcome of DNR rules (`ERR_BLOCKED_BY_CLIENT`, redirects to the extension),
 * then pairs blocks, redirects and exceptions with the matches the browser
 * reports through `declarativeNetRequest.getMatchedRules`.
 *
 * Logs are kept per tab in `storage.session` (`log:<tabId>`): memory only,
 * never written to disk, cleared when the tab closes or the browser quits.
 */
import { browser } from 'wxt/browser';
import { net } from './net';
import { toResourceType, type Rule } from './dnr-match';
import {
  attribute,
  ATTRIBUTION_TTL_MS,
  clipUrl,
  isLogKey,
  logKey,
  MATCH_WINDOW_MS,
  needsRule,
  newTabLog,
  upsertEntry,
  type LogEntry,
  type Outcome,
  type RuleMatch,
  type TabLog,
} from './request-log-core';
import { takeBlocks } from './insights-core';
import { noteBlocks } from './insights';
import { isUpdateRule } from './updates-core';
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

function loadDynamic(): Promise<Map<number, Rule>> {
  if (!dynamicRules || Date.now() - dynamicRules.at > 5000) {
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
  const ids = [...new Set(matches.map((m) => (dynamic(m) ? '_dynamic' : m.rulesetId)))];
  const tables = new Map(
    await Promise.all(
      ids.map(async (id) => [id, await (id.startsWith('_') ? loadDynamic() : loadRuleset(id))] as const),
    ),
  );
  return (m) => tables.get(dynamic(m) ? '_dynamic' : m.rulesetId)?.get(m.ruleId);
}

async function matchedRules(tabId: number, since: number): Promise<RuleMatch[]> {
  try {
    const [{ rulesMatchedInfo }, origins, userOrigins] = await Promise.all([
      net().getMatchedRules({ tabId, minTimeStamp: since }),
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
        ...(origin ? { update: true as const } : user ? { user: true as const } : {}),
        ...(cname ? { cname } : {}),
      };
    });
  } catch {
    return [];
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
    const notBefore = Date.now() - ATTRIBUTION_TTL_MS;
    if (log.entries.some((e) => needsRule(e) && e.t >= notBefore)) {
      const matches = await matchedRules(tabId, Math.max(log.startedAt, notBefore) - MATCH_WINDOW_MS);
      if (matches.length) attribute(log, matches, await resolveRules(matches), notBefore);
    }
    // Blocks attributed to an ad or tracker list go to the privacy report once.
    noteBlocks(takeBlocks(log));
    try {
      await browser.storage.session.set({ [logKey(tabId)]: log });
    } catch {
      // Over the session-storage quota: keep the newest half and retry once.
      const over = Math.ceil(log.entries.length / 2);
      log.entries.splice(0, over);
      log.dropped += over;
      await browser.storage.session.set({ [logKey(tabId)]: log }).catch(() => {});
    }
  }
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

function record(d: RequestDetails, outcome: Outcome) {
  if (d.tabId < 0) return;
  if (!d.url.startsWith('http') && !d.url.startsWith('ws')) return;
  run(async () => {
    const type = toResourceType(d.type);
    let log = await logFor(d.tabId);
    if (type === 'main_frame' && outcome === 'pending') {
      // A new top-level page starts a new log.
      log = newTabLog(d.tabId, d.url, d.timeStamp);
      logs.set(d.tabId, log);
    }
    if (!log) {
      if (type !== 'main_frame') return;
      log = newTabLog(d.tabId, d.url, d.timeStamp);
      logs.set(d.tabId, log);
    }
    // Late events for the previous page.
    if (d.timeStamp < log.startedAt && !log.entries.some((e) => e.id === d.requestId)) return;
    const initiator = type === 'main_frame' ? undefined : hostOf(d.initiator ?? d.documentUrl ?? d.originUrl);
    const entry: LogEntry = {
      id: d.requestId,
      t: d.timeStamp,
      url: clipUrl(d.url),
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
      logs.delete(tabId);
      dirty.delete(tabId);
      await browser.storage.session.remove(logKey(tabId));
    });
  });

  // Drop logs of tabs that no longer exist (e.g. after the browser restored a session).
  run(async () => {
    const [all, tabs] = await Promise.all([browser.storage.session.get(null), browser.tabs.query({})]);
    const open = new Set(tabs.map((t) => t.id));
    const stale = Object.keys(all).filter((k) => isLogKey(k) && !open.has(Number(k.slice(4))));
    if (stale.length) await browser.storage.session.remove(stale);
  });
}
