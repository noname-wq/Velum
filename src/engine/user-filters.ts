/**
 * The user's own filters, background side (see `user-filters-core.ts`).
 *
 * - Network filters: `syncUserFilterRules` installs the compiled rules of the
 *   enabled sources as dynamic rules within `USER_CAPS`. Regular expressions
 *   the browser cannot run are left out, and a source the browser rejects is
 *   left out as a whole; the rest still apply.
 * - Element hiding and scriptlets are applied on navigation by the cosmetic and
 *   scriptlet engines, which read the compiled sources (`user-filters-data.ts`).
 * - Subscriptions are downloaded again once a day. The background cannot
 *   compile (the converter is too large for it), so on Chromium it hands the
 *   work to an offscreen document for the time it takes. Where there is no
 *   offscreen document (Firefox), the dashboard refreshes stale lists when it
 *   opens.
 */
import { browser } from 'wxt/browser';
import { net } from './net';
import {
  isUserRule,
  planUserRules,
  USER_RULE_BASE,
  USER_RULE_END,
  USER_RULES_KEY,
  USER_STATUS_KEY,
  type CompileJob,
  type CompileMessage,
  type CompileResult,
  type UserRulesStatus,
  type UserSource,
} from './user-filters-core';
import { validateRule } from './updates-core';
import { enabledSources, getUserFilters, staleJobs, storeResult } from './user-filters-data';
import { kv } from '../platform/ext';
import { userDataKey } from './user-filters-core';

export { isUserRule };

const ALARM = 'velum-user-filters';
/** `storage.local`: source ids of the managed subscriptions last seen, so their data goes when the policy drops them. */
export const MANAGED_SOURCES_KEY = 'managedSources';
const OFFSCREEN_URL = 'offscreen.html';

// ── Network rules ───────────────────────────────────────────────────────────

const regexVerdicts = new Map<string, Promise<boolean>>();

/** Whether the browser can run a regular-expression filter (cached per expression). */
function regexSupported(regex: string, caseSensitive: boolean): Promise<boolean> {
  const dnr = net();
  if (typeof dnr.isRegexSupported !== 'function') return Promise.resolve(true);
  const key = `${caseSensitive ? 1 : 0}${regex}`;
  let p = regexVerdicts.get(key);
  if (!p) {
    p = dnr
      .isRegexSupported({ regex, isCaseSensitive: caseSensitive })
      .then((r) => r.isSupported)
      .catch(() => false);
    regexVerdicts.set(key, p);
  }
  return p;
}

const validRule = (rule: unknown) => {
  try {
    validateRule(rule);
    return true;
  } catch {
    return false;
  }
};

/**
 * Sources with the regular expressions the browser cannot run left out, and
 * every rule checked again as filter updates are (no tab targets, redirects
 * only to bundled resources).
 */
async function withSupportedRegex(sources: UserSource[]): Promise<{ sources: UserSource[]; unsupported: UserRulesStatus['unsupported'] }> {
  const unsupported: UserRulesStatus['unsupported'] = [];
  const out: UserSource[] = [];
  for (const input of sources) {
    const valid = input.data.network.filter((n) => validRule(n.rule));
    const src = valid.length === input.data.network.length ? input : { ...input, data: { ...input.data, network: valid } };
    const verdicts = await Promise.all(
      src.data.network.map(({ rule }) => {
        const regex = rule.condition.regexFilter;
        return typeof regex === 'string' ? regexSupported(regex, rule.condition.isUrlFilterCaseSensitive === true) : true;
      }),
    );
    const network = src.data.network.filter((n, i) => {
      if (!verdicts[i]) unsupported.push({ rulesetId: src.rulesetId, filter: n.source });
      return verdicts[i];
    });
    out.push(network.length === src.data.network.length ? src : { ...src, data: { ...src.data, network } });
  }
  return { sources: out, unsupported };
}

const sameRules = (a: Browser.declarativeNetRequest.Rule[], b: Browser.declarativeNetRequest.Rule[]) =>
  a.length === b.length && JSON.stringify([...a].sort((x, y) => x.id - y.id)) === JSON.stringify([...b].sort((x, y) => x.id - y.id));

async function applyRules(rules: Browser.declarativeNetRequest.Rule[]): Promise<void> {
  const dnr = net();
  const current = (await dnr.getDynamicRules()).filter((r) => r.id >= USER_RULE_BASE && r.id < USER_RULE_END);
  if (sameRules(current, rules)) return;
  await dnr.updateDynamicRules({ removeRuleIds: current.map((r) => r.id), addRules: rules });
}

/**
 * Brings the dynamic rules of the user's filters in line with the enabled
 * sources. If the browser rejects the rules, sources are added one at a time
 * and those it rejects are left out.
 */
export async function syncUserFilterRules(): Promise<void> {
  const { sources, unsupported } = await withSupportedRegex(await enabledSources());
  let plan = planUserRules(sources);
  const rejected: Record<string, string> = {};
  try {
    await applyRules(plan.rules as Browser.declarativeNetRequest.Rule[]);
  } catch {
    const accepted: UserSource[] = [];
    for (const src of sources) {
      const attempt = planUserRules([...accepted, src]);
      try {
        await applyRules(attempt.rules as Browser.declarativeNetRequest.Rule[]);
        accepted.push(src);
      } catch (err) {
        rejected[src.rulesetId] = (err as Error).message;
      }
    }
    plan = planUserRules(accepted);
    await applyRules(plan.rules as Browser.declarativeNetRequest.Rule[]).catch(() => {});
  }
  const status: UserRulesStatus = { rules: plan.rules.length, skipped: plan.skipped, rejected, unsupported };
  await browser.storage.local.set({ [USER_RULES_KEY]: plan.origins, [USER_STATUS_KEY]: status });
}

// ── Refreshing subscriptions ────────────────────────────────────────────────

interface OffscreenApi {
  createDocument(params: { url: string; reasons: string[]; justification: string }): Promise<void>;
  closeDocument(): Promise<void>;
}

const offscreenApi = () => (globalThis as { chrome?: { offscreen?: OffscreenApi } }).chrome?.offscreen;

/** Whether this browser can compile filters without an open dashboard. */
export const canCompileInBackground = () => !!offscreenApi();

/** Compiles sources in an offscreen document; null where there is none. */
async function compileOffscreen(jobs: CompileJob[]): Promise<CompileResult[] | null> {
  const offscreen = offscreenApi();
  if (!offscreen) return null;
  const contexts = await browser.runtime
    .getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT' as Browser.runtime.ContextType] })
    .catch(() => []);
  if (!contexts.length) {
    await offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: ['DOM_PARSER'],
      justification: 'Compile the filter lists the user subscribed to and their own filters into browser rules',
    });
  }
  try {
    const res = (await browser.runtime.sendMessage({ type: 'userFilters:compile', target: 'offscreen', jobs } satisfies CompileMessage)) as
      | { results: CompileResult[] }
      | undefined;
    return res?.results ?? [];
  } finally {
    await offscreen.closeDocument().catch(() => {});
  }
}

let refreshing: Promise<void> | null = null;

/** Compiles what is stale in the offscreen document (Chromium). */
export function refreshUserFilters(): Promise<void> {
  refreshing ??= (async () => {
    try {
      const jobs = await staleJobs();
      if (!jobs.length) return;
      const results = await compileOffscreen(jobs);
      for (const r of results ?? []) await storeResult(r);
    } catch (err) {
      console.error('[velum] user filters', err);
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/**
 * Deletes the compiled data of subscriptions an organisation's policy no
 * longer lists. Runs at start and whenever the policy changes.
 */
export async function pruneManagedSources(): Promise<void> {
  const now = (await getUserFilters()).subscriptions.filter((s) => s.managed).map((s) => s.id);
  const before = await kv.get<string[]>(MANAGED_SOURCES_KEY, []);
  const gone = before.filter((id) => !now.includes(id));
  if (gone.length) await browser.storage.local.remove(gone.map(userDataKey));
  if (gone.length || now.length !== before.length) await kv.set(MANAGED_SOURCES_KEY, now);
}

/** Hourly look for stale subscriptions; each is downloaded once a day. */
export async function startUserFilters(): Promise<void> {
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM) void refreshUserFilters();
  });
  browser.storage.onChanged.addListener((_changes, area) => {
    if (area === 'managed') void pruneManagedSources().catch((err) => console.error('[velum] managed sources', err));
  });
  void pruneManagedSources().catch((err) => console.error('[velum] managed sources', err));
  if (!canCompileInBackground()) return;
  if (!(await browser.alarms.get(ALARM))) await browser.alarms.create(ALARM, { delayInMinutes: 2, periodInMinutes: 60 });
}
