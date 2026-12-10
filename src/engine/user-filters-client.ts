/**
 * The user's own filters, dashboard side: saves “My filters”, manages
 * subscriptions and tests filters on an open tab. Compiling runs here, in the
 * page (the converter is loaded with the “My filters” page only); the
 * background applies what is stored. In the design preview everything stays
 * in `localStorage` and nothing is downloaded.
 */
import { browser } from 'wxt/browser';
import { isExtension, kv } from '../platform/ext';
import { textOf, TextError } from '../i18n';
import { matchesCondition, type MatchRequest, type RuleCondition } from './dnr-match';
import type { ActivityProbe } from './page-activity-core';
import { readLog } from './request-log-client';
import { webHostname } from './scopes';
import {
  MAX_MINE_BYTES,
  MAX_SUBSCRIPTIONS,
  MINE,
  subscriptionUrl,
  USER_FILTERS_KEY,
  USER_STATUS_KEY,
  userDataKey,
  userGenericSelectors,
  userRulesetId,
  userScriptletCalls,
  userSiteSelectors,
  userView,
  type CompiledFilters,
  type StoredSource,
  type Subscription,
  type UserFilterSettings,
  type UserRulesStatus,
} from './user-filters-core';
import { getStoredUserFilters, getUserFilters, readSource, staleJobs, storeResult } from './user-filters-data';

export { getUserFilters, readSource, USER_FILTERS_KEY, USER_STATUS_KEY };

/** The converter is large: load it only when something is compiled. */
const compiler = () => import('./user-filters-compile');

/** Compiles filter text without saving it (the editor's lint). */
export async function lint(text: string): Promise<CompiledFilters> {
  return (await compiler()).compileFilters(text, { trusted: true });
}

/** Compiles and saves “My filters”. */
export async function saveMine(text: string): Promise<CompiledFilters> {
  if (new Blob([text]).size > MAX_MINE_BYTES) throw new TextError('filters_err_mine_too_large');
  const data = await lint(text);
  const settings = await getStoredUserFilters();
  const stored: StoredSource = { data };
  // One write: the background sees the text and its compiled form together.
  await setMany({ [USER_FILTERS_KEY]: { ...settings, text }, [userDataKey(MINE)]: stored });
  return data;
}

export async function setMineEnabled(enabled: boolean): Promise<void> {
  await kv.set(USER_FILTERS_KEY, { ...(await getStoredUserFilters()), enabled });
}

async function setMany(items: Record<string, unknown>): Promise<void> {
  if (isExtension) await browser.storage.local.set(items);
  else for (const [k, v] of Object.entries(items)) await kv.set(k, v);
}

const newId = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return [...bytes].map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, 10);
};

/** Downloads, compiles and adds a subscription. Nothing is added if the list cannot be used. */
export async function addSubscription(address: string): Promise<Subscription> {
  const url = subscriptionUrl(address);
  if (!url) throw new TextError('filters_err_address');
  const settings = await getStoredUserFilters();
  if (settings.subscriptions.length >= MAX_SUBSCRIPTIONS) throw new TextError('filters_err_too_many', { max: MAX_SUBSCRIPTIONS });
  // Managed subscriptions count as present too.
  if ((await getUserFilters()).subscriptions.some((s) => s.url === url.href)) throw new TextError('filters_err_duplicate');
  if (!isExtension) throw new TextError('filters_err_preview');
  const data = await (await compiler()).compileSubscription(url.href);
  if (!data.filters) throw new TextError('filters_err_empty');
  const sub: Subscription = { id: newId(), url: url.href, title: data.title ?? url.hostname, enabled: true, addedAt: Date.now() };
  const now = Date.now();
  await setMany({
    [userDataKey(sub.id)]: { data, fetchedAt: now, checkedAt: now } satisfies StoredSource,
    [USER_FILTERS_KEY]: { ...settings, subscriptions: [...settings.subscriptions, sub] } satisfies UserFilterSettings,
  });
  return sub;
}

export async function removeSubscription(id: string): Promise<void> {
  const settings = await getStoredUserFilters();
  await kv.set(USER_FILTERS_KEY, { ...settings, subscriptions: settings.subscriptions.filter((s) => s.id !== id) });
  if (isExtension) await browser.storage.local.remove(userDataKey(id));
}

export async function setSubscriptionEnabled(id: string, enabled: boolean): Promise<void> {
  const settings = await getStoredUserFilters();
  await kv.set(USER_FILTERS_KEY, {
    ...settings,
    subscriptions: settings.subscriptions.map((s) => (s.id === id ? { ...s, enabled } : s)),
  });
}

/** Downloads and compiles subscriptions again: one, or every enabled one (`id` omitted). */
export async function updateSubscriptions(id?: string): Promise<void> {
  const settings = await getUserFilters();
  const subs = settings.subscriptions.filter((s) => (id ? s.id === id : s.enabled));
  const { compileSubscription } = await compiler();
  await Promise.all(
    subs.map(async (s) => {
      try {
        await storeResult({ id: s.id, data: await compileSubscription(s.url) });
      } catch (err) {
        await storeResult({ id: s.id, error: (err as Error).message, errorText: textOf(err) });
      }
    }),
  );
}

/**
 * Where the background cannot compile (no offscreen document: Firefox), the
 * dashboard brings stale sources up to date when it opens.
 */
export async function refreshIfStale(): Promise<boolean> {
  if (!isExtension || (globalThis as { chrome?: { offscreen?: unknown } }).chrome?.offscreen) return false;
  const jobs = await staleJobs();
  if (!jobs.length) return false;
  const { compileFilters, compileSubscription } = await compiler();
  for (const job of jobs) {
    try {
      const data = job.url ? await compileSubscription(job.url) : await compileFilters(job.text ?? '', { trusted: job.trusted });
      await storeResult({ id: job.id, data });
    } catch (err) {
      await storeResult({ id: job.id, error: (err as Error).message, errorText: textOf(err) });
    }
  }
  return true;
}

export const readRulesStatus = () => kv.get<UserRulesStatus | null>(USER_STATUS_KEY, null);

// ── Test on a tab ───────────────────────────────────────────────────────────

export interface TestHit {
  /** Filter as written (or as Velum wrote it back, for hiding and scriptlets). */
  filter: string;
  kind: 'network' | 'hiding' | 'scriptlet';
  /** Requests in the tab's log the filter matches, or elements it matches on the page now. */
  count: number;
}

export interface TestReport {
  pageUrl: string;
  /** Requests checked (the tab's request log). */
  requests: number;
  hits: TestHit[];
  /** Filters checked. */
  checked: number;
}

type Probe = { __velumActivity?: ActivityProbe };

async function probe<T>(tabId: number, frameId: number, func: (...args: never[]) => T, args: unknown[] = []): Promise<T | null> {
  try {
    const [res] = await browser.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, func: func as () => T, args: args as [] });
    return (res?.result as T | undefined) ?? null;
  } catch {
    return null;
  }
}

/**
 * What the compiled (not yet saved) filters would do on the page in a tab:
 * network filters against the requests in the tab's log, hiding against the
 * elements on the page, scriptlets by site. Nothing on the page changes.
 */
export async function testOnTab(tabId: number, data: CompiledFilters): Promise<TestReport | null> {
  const frames = (await browser.webNavigation.getAllFrames({ tabId }).catch(() => null)) ?? [];
  const top = frames.find((f) => f.frameId === 0);
  if (!top || !webHostname(top.url)) return null;
  const log = await readLog(tabId);
  const hits = new Map<string, TestHit>();
  const add = (filter: string, kind: TestHit['kind'], count: number) => {
    const prev = hits.get(`${kind}\n${filter}`);
    hits.set(`${kind}\n${filter}`, { filter, kind, count: (prev?.count ?? 0) + count });
  };

  // Network: each rule against each logged request.
  const entries = log?.entries ?? [];
  for (const { rule, source } of data.network) {
    let count = 0;
    for (const e of entries) {
      const req: MatchRequest = { url: e.url, type: e.type, initiatorHost: e.initiator, method: e.method };
      if (matchesCondition(rule.condition as RuleCondition, req)) count++;
    }
    if (count) add(source, 'network', count);
  }

  // Hiding and scriptlets, frame by frame.
  const view = userView([{ rulesetId: userRulesetId('test'), data }]);
  let checked = data.network.length;
  for (const f of frames) {
    const host = webHostname(f.url);
    if (!host) continue;
    try {
      await browser.scripting.executeScript({ target: { tabId, frameIds: [f.frameId] }, files: ['/activity.js'] });
    } catch {
      continue;
    }
    const keys = (await probe(tabId, f.frameId, () => (globalThis as Probe).__velumActivity?.keys() ?? [])) ?? [];
    const css = [...userSiteSelectors(view, host, 'specific'), ...userGenericSelectors(view, host, keys, true)];
    const procedural = userSiteSelectors(view, host, 'procedural');
    checked += css.length + procedural.length;
    const counts = await probe(
      tabId,
      f.frameId,
      (c: string[], p: string[]) => (globalThis as Probe).__velumActivity?.count(c, p) ?? null,
      [css.map((s) => s.selector), procedural.map((s) => s.selector)],
    );
    css.forEach((s, i) => {
      const n = counts?.css[i] ?? 0;
      if (n > 0) add(`${s.host ?? ''}##${s.selector}`, 'hiding', n);
    });
    procedural.forEach((s, i) => {
      const n = counts?.procedural[i] ?? 0;
      if (n > 0) add(`${s.host ?? ''}##${s.selector}`, 'hiding', n);
    });
    for (const { call, host: key } of userScriptletCalls(view, host)) add(`${key ?? ''}##+js(${call.join(', ')})`, 'scriptlet', 1);
  }

  return {
    pageUrl: top.url,
    requests: entries.length,
    hits: [...hits.values()].sort((a, b) => b.count - a.count),
    checked,
  };
}
