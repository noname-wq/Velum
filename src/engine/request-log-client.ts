/**
 * Request log, read side: used by the dashboard and the DevTools panel. Reads
 * per-tab logs from `storage.session` and resolves rules to their source filter
 * and list. Firefox's DevTools panel has no `tabs` or `storage.session`: it reads
 * the logs through the background instead (`logRelay`, `request-log-relay.ts`).
 * Outside the extension (design preview) it serves a demo log.
 */
import { browser } from 'wxt/browser';
import { isExtension } from '../platform/ext';
import { CATALOG, rulesetIdFor } from '../lists/catalog';
import { listName, tweakTitle } from '../lists/texts';
import { t } from '../i18n';
import { PAUSED_REQUESTS_RULE_ID, PAUSED_SITES_RULE_ID, SITE_EXCEPTION_RULE_BASE } from './dnr';
import { levelOfRule } from './levels-core';
import { GPC_RULE_ID, isCleanLinksRule, isUnwrapBypassRule, isUnwrapRule } from './privacy';
import { isThreatBypassRule, isThreatRule } from './threats';
import { isSkipRule } from './url-skip-core';
import { categorize, type Category } from './categories';
import { filterText, logKey, type LogEntry, type RuleRef, type TabLog } from './request-log-core';
import { changedLogTabs, LOG_WATCH_PORT, logRelay, type LogRelayMessage } from './request-log-relay-core';
import { updateRuleOrigins } from './updates-data';
import { isUserRuleset, MINE, sourceIdOf, userRulesetId } from './user-filters-core';
import { isTweakRuleset, tweakOf } from '../lists/tweaks';
import { getUserFilters, userRuleOrigins } from './user-filters-data';

export interface LoggedTab {
  tabId: number;
  title: string;
  url: string;
  favIconUrl: string | null;
  requests: number;
  blocked: number;
  active: boolean;
}

/** Open tabs that have a log, most recently used first. */
export async function loggedTabs(): Promise<LoggedTab[]> {
  if (!isExtension) {
    const log = demoLog();
    return [{
      tabId: log.tabId,
      title: 'World news — Example News',
      url: log.pageUrl,
      favIconUrl: null,
      requests: log.entries.length,
      blocked: log.entries.filter((e) => e.outcome === 'blocked' || e.outcome === 'redirected').length,
      active: true,
    }];
  }
  if (logRelay()) return (await ask<LoggedTab[]>({ type: 'log:tabs' })) ?? [];
  const [all, tabs] = await Promise.all([browser.storage.session.get(null), browser.tabs.query({})]);
  const out: (LoggedTab & { lastAccessed: number })[] = [];
  for (const tab of tabs) {
    if (tab.id === undefined) continue;
    const log = all[logKey(tab.id)] as TabLog | undefined;
    if (!log) continue;
    out.push({
      tabId: tab.id,
      title: tab.title || log.pageUrl,
      url: tab.url ?? log.pageUrl,
      favIconUrl: tab.favIconUrl ?? null,
      requests: log.entries.length + log.dropped,
      blocked: log.entries.filter((e) => e.outcome === 'blocked' || e.outcome === 'redirected').length,
      active: tab.active ?? false,
      lastAccessed: (tab as { lastAccessed?: number }).lastAccessed ?? 0,
    });
  }
  return out.sort((a, b) => b.lastAccessed - a.lastAccessed).map(({ lastAccessed: _, ...t }) => t);
}

export async function readLog(tabId: number): Promise<TabLog | null> {
  if (!isExtension) return tabId === demoLog().tabId ? demoLog() : null;
  if (logRelay()) return ask<TabLog>({ type: 'log:read', tabId });
  const key = logKey(tabId);
  return ((await browser.storage.session.get(key))[key] as TabLog | undefined) ?? null;
}

/**
 * Calls `fn` whenever any tab's log changes (an empty list: any may have changed);
 * returns an unsubscribe function.
 */
export function watchLogs(fn: (tabIds: number[]) => void): () => void {
  if (!isExtension) return () => {};
  if (logRelay()) return watchThroughBackground(fn);
  const handler = (changes: Record<string, unknown>, area: string) => {
    if (area !== 'session') return;
    const ids = changedLogTabs(changes);
    if (ids.length) fn(ids);
  };
  browser.storage.onChanged.addListener(handler);
  return () => browser.storage.onChanged.removeListener(handler);
}

/** Asks the background (Firefox DevTools panel); null when it cannot answer. */
export const ask = <T>(msg: LogRelayMessage): Promise<T | null> =>
  browser.runtime.sendMessage(msg).then((res) => (res ?? null) as T | null, () => null);

/** The background posts the tab ids whose log changed; reconnects if it restarts. */
function watchThroughBackground(fn: (tabIds: number[]) => void): () => void {
  let port: ReturnType<typeof browser.runtime.connect> | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const connect = () => {
    port = browser.runtime.connect({ name: LOG_WATCH_PORT });
    port.onMessage.addListener((ids: unknown) => {
      if (Array.isArray(ids) && ids.every(Number.isInteger) && ids.length) fn(ids as number[]);
    });
    port.onDisconnect.addListener(() => {
      port = null;
      if (stopped) return;
      retry = setTimeout(() => {
        retry = null;
        connect();
        // Changes may have been missed while disconnected: let the view re-read.
        fn([]);
      }, 1000);
    });
  };
  connect();
  return () => {
    stopped = true;
    if (retry) clearTimeout(retry);
    port?.disconnect();
  };
}

// ── Rules → filters and lists ───────────────────────────────────────────────
const sourceFiles = new Map<string, Promise<string[]>>();

function sources(rulesetId: string): Promise<string[]> {
  let p = sourceFiles.get(rulesetId);
  if (!p) {
    p = isExtension
      ? fetch(browser.runtime.getURL(`/sources/${rulesetId}.json` as '/'))
          .then((r) => r.json() as Promise<string[]>)
          .catch(() => [])
      : Promise.resolve(DEMO_SOURCES[rulesetId] ?? []);
    sourceFiles.set(rulesetId, p);
  }
  return p;
}

export interface RuleInfo {
  /** Filter text as written in the list, when known. */
  filter?: string;
  /** Filter-list name, or a description for Velum's own rules. */
  list: string;
  category: Category | 'security' | 'velum';
}

/** Names of the user's subscriptions by ruleset id, for `describeList` (see `loadSourceNames`). */
let sourceNames: Record<string, string> = {};

/** Loads the names of the user's subscriptions, so `describeList` can name them. */
export async function loadSourceNames(): Promise<void> {
  if (!isExtension) return;
  const settings = await getUserFilters();
  sourceNames = Object.fromEntries(settings.subscriptions.map((s) => [userRulesetId(s.id), s.title || s.url]));
}

export async function describeRule(rule: RuleRef): Promise<RuleInfo> {
  if (rule.popup !== undefined) {
    if (isUserRuleset(rule.rulesetId)) await loadSourceNames();
    return { ...(rule.popup ? { filter: rule.popup } : {}), ...describeList(rule.rulesetId) };
  }
  if (rule.user) {
    await loadSourceNames();
    const [, source] = (isExtension ? await userRuleOrigins() : {})[rule.ruleId] ?? [];
    const filter = filterText(source, rule);
    return { ...(filter ? { filter } : {}), ...describeList(rule.rulesetId) };
  }
  if (rule.update) {
    const [, source] = (isExtension ? await updateRuleOrigins() : {})[rule.ruleId] ?? [];
    const filter = filterText(source, rule);
    const list = describeList(rule.rulesetId);
    return { ...(filter ? { filter } : {}), ...list, list: t('log_rule_update', { list: list.list }) };
  }
  if (rule.rulesetId === '_session')
    return isThreatBypassRule(rule.ruleId)
      ? { list: t('log_rule_threat_bypass'), category: 'security' }
      : isUnwrapBypassRule(rule.ruleId)
        ? { list: t('log_rule_unwrap_bypass'), category: 'velum' }
        : { list: t('log_rule_fix_test'), category: 'velum' };
  if (rule.rulesetId === '_dynamic') {
    const list =
      rule.ruleId === PAUSED_SITES_RULE_ID || rule.ruleId === PAUSED_REQUESTS_RULE_ID
        ? t('log_rule_paused')
        : levelOfRule(rule.ruleId) === 'strict'
          ? t('log_rule_strict')
          : levelOfRule(rule.ruleId) === 'lockdown'
            ? t('log_rule_lockdown')
            : rule.ruleId === GPC_RULE_ID
              ? t('log_rule_gpc')
              : isCleanLinksRule(rule.ruleId)
                ? t('log_rule_clean_links')
                : isUnwrapRule(rule.ruleId) || isSkipRule(rule.ruleId)
                  ? t('log_rule_unwrap')
                  : isThreatRule(rule.ruleId)
                    ? t('log_rule_threat')
                  : rule.ruleId >= SITE_EXCEPTION_RULE_BASE
                    ? t('log_rule_site_exception')
                    : t('log_rule_yours');
    return { list, category: 'velum' };
  }
  const filter = filterText((await sources(rule.rulesetId))[rule.ruleId - 1], rule);
  return { ...(filter ? { filter } : {}), ...describeList(rule.rulesetId) };
}

/** Name and category of the filter list behind a ruleset id. */
export function describeList(rulesetId: string): Omit<RuleInfo, 'filter'> {
  if (isUserRuleset(rulesetId)) {
    const id = sourceIdOf(rulesetId);
    return { list: id === MINE ? t('my_filters') : (sourceNames[rulesetId] ?? t('fix_subscribed_list')), category: 'velum' };
  }
  if (isTweakRuleset(rulesetId)) {
    const tweak = tweakOf(rulesetId);
    return { list: t('log_rule_tweak', { tweak: tweak ? tweakTitle(tweak) : t('log_rule_tweak_removed') }), category: 'velum' };
  }
  const list = CATALOG.find((l) => rulesetIdFor(l) === rulesetId);
  return {
    list: list ? listName(list) : rulesetId,
    category: list?.category === 'security' ? 'security' : categorize(rulesetId),
  };
}

// ── Demo data for the design preview ────────────────────────────────────────
const DEMO_SOURCES: Record<string, string[]> = {
  'ads-easylist': ['||{host}^$third-party', '/pagead/ads?'],
  'trackers-easyprivacy': ['||{host}^', '||google-analytics.com/g/collect'],
  'ads-ubo-filters': ['||googletagmanager.com/gtag/js$script,redirect=googletagmanager_gtm.js'],
  'annoyances-adguard-cookies': ['||cdn.cookielaw.org^$third-party'],
};

let demo: TabLog | null = null;

function demoLog(): TabLog {
  if (demo) return demo;
  const t0 = Date.now() - 8000;
  let n = 0;
  const e = (dt: number, url: string, type: LogEntry['type'], outcome: LogEntry['outcome'], rule?: Omit<RuleRef, 'at'>): LogEntry => ({
    id: String(++n),
    t: t0 + dt,
    url,
    type,
    method: 'GET',
    frameId: 0,
    outcome,
    ...(type === 'main_frame' ? {} : { initiator: 'news.example.com' }),
    ...(rule ? { rule: { ...rule, at: t0 + dt } } : {}),
  });
  demo = {
    tabId: 1,
    pageUrl: 'https://news.example.com/world/article',
    startedAt: t0,
    dropped: 0,
    entries: [
      e(0, 'https://news.example.com/world/article', 'main_frame', 'allowed'),
      e(142, 'https://news.example.com/assets/app.css', 'stylesheet', 'allowed'),
      e(150, 'https://news.example.com/assets/app.js', 'script', 'allowed'),
      e(188, 'https://fonts.gstatic.com/s/inter/v13/inter.woff2', 'font', 'allowed'),
      e(240, 'https://www.googletagmanager.com/gtag/js?id=G-XXXX', 'script', 'redirected', { rulesetId: 'ads-ubo-filters', ruleId: 1 }),
      e(251, 'https://securepubads.g.doubleclick.net/tag/js/gpt.js', 'script', 'blocked', { rulesetId: 'ads-easylist', ruleId: 1, domain: 'doubleclick.net' }),
      e(263, 'https://cdn.cookielaw.org/scripttemplates/otSDKStub.js', 'script', 'blocked', { rulesetId: 'annoyances-adguard-cookies', ruleId: 1 }),
      e(310, 'https://news.example.com/img/hero.jpg', 'image', 'allowed'),
      e(402, 'https://www.google-analytics.com/g/collect?v=2&tid=G-XXXX', 'ping', 'blocked', { rulesetId: 'trackers-easyprivacy', ruleId: 2 }),
      e(415, 'https://news.example.com/api/comments?id=4812', 'xmlhttprequest', 'allowed'),
      e(530, 'https://static.chartbeat.com/js/chartbeat.js', 'script', 'blocked', { rulesetId: 'trackers-easyprivacy', ruleId: 1, domain: 'chartbeat.com' }),
      e(612, 'https://pagead2.googlesyndication.com/pagead/ads?client=ca-pub-1', 'sub_frame', 'blocked', { rulesetId: 'ads-easylist', ruleId: 2 }),
      e(890, 'https://news.example.com/img/thumb-1.webp', 'image', 'allowed'),
      e(905, 'https://news.example.com/img/thumb-2.webp', 'image', 'allowed'),
      e(1240, 'https://news.example.com/api/live?since=1712', 'xmlhttprequest', 'pending'),
    ],
  };
  return demo;
}
