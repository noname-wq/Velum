/**
 * Malicious-site warning (background side). See `threats-core.ts`.
 *
 * - Warning rules: dynamic `redirect` rules, one per chunk of hosts from the
 *   enabled security lists, that send a top-level navigation to such a host
 *   to `warning.html#<url>`. They sit at `USER_PRIORITY - 1`, so a paused site
 *   and a running “Fix this site” test (`allowAllRequests` at
 *   `USER_PRIORITY`) are left alone, like the privacy rules.
 * - “Continue anyway”: a session `allow` rule for that host in that tab only,
 *   at `USER_PRIORITY`, which also lets the page load its own resources (the
 *   list blocks them everywhere else). It ends with the tab or the browser
 *   session.
 */
import { browser } from 'wxt/browser';
import { USER_PRIORITY } from './dnr';
import { ALL_RESOURCE_TYPES } from './privacy';
import { ENGINE_KEY, type EngineStatus } from './rulesets';
import { kv } from '../platform/ext';
import { CATALOG, rulesetIdFor } from '../lists/catalog';
import { blockedHosts, httpHostname, isThreatMessage, matchesHost, WARNING_PAGE, type ThreatLookup } from './threats-core';
import { networkPlan } from './updates';
import { activeUpdate } from './updates-data';
import type { UpdatePayload } from './updates-core';
import type { DnrRule } from '../../scripts/lib/optimize';

/** Warning rules take ids `THREAT_RULE_BASE..THREAT_RULE_BASE + 9`. */
export const THREAT_RULE_BASE = 50;
const THREAT_RULE_MAX = 10;
/** Hosts per warning rule, to keep each rule small. */
const HOSTS_PER_RULE = 5_000;
/**
 * Session rules for “Continue anyway” (one per tab) take ids from
 * `THREAT_BYPASS_RULE_MAX` down. “Fix this site” tests use the tab id, which
 * stays far below.
 */
const THREAT_BYPASS_RULE_MAX = 2 ** 31 - 1;
const THREAT_BYPASS_RULE_MIN = 2_100_000_000;

export const SECURITY_RULESETS: readonly string[] = CATALOG.filter((l) => l.category === 'security').map(rulesetIdFor);

export const isThreatRule = (ruleId: number) => ruleId >= THREAT_RULE_BASE && ruleId < THREAT_RULE_BASE + THREAT_RULE_MAX;
export const isThreatBypassRule = (ruleId: number) => ruleId >= THREAT_BYPASS_RULE_MIN;

/** Full URL of the warning page (`runtime.getURL(WARNING_PAGE)`). */
export const warningPageUrl = () => browser.runtime.getURL(WARNING_PAGE as '/');

export function threatRules(hosts: string[], warningPage = warningPageUrl()): Browser.declarativeNetRequest.Rule[] {
  const chunks = Math.ceil(hosts.length / HOSTS_PER_RULE);
  if (chunks > THREAT_RULE_MAX) throw new Error(`Too many dangerous hosts (${hosts.length})`);
  return Array.from({ length: chunks }, (_, i) => ({
    id: THREAT_RULE_BASE + i,
    priority: USER_PRIORITY - 1,
    action: { type: 'redirect', redirect: { regexSubstitution: `${warningPage}#\\0` } },
    condition: {
      // The whole address, so the page knows where the user was going.
      regexFilter: '^https?://.*',
      requestDomains: hosts.slice(i * HOSTS_PER_RULE, (i + 1) * HOSTS_PER_RULE),
      resourceTypes: ['main_frame'],
    },
  })) as Browser.declarativeNetRequest.Rule[];
}

const hostFiles = new Map<string, Promise<string[]>>();

/** Hosts of a security ruleset (`threats/<rulesetId>.json`), or none when it was not compiled. */
function hostsOf(rulesetId: string): Promise<string[]> {
  let p = hostFiles.get(rulesetId);
  if (!p) {
    p = fetch(browser.runtime.getURL(`/threats/${rulesetId}.json` as '/'))
      .then((r) => (r.ok ? (r.json() as Promise<string[]>) : []))
      .catch(() => []);
    hostFiles.set(rulesetId, p);
  }
  return p;
}

const bundledRules = new Map<string, Promise<DnrRule[]>>();

function rulesOf(rulesetId: string): Promise<DnrRule[]> {
  let p = bundledRules.get(rulesetId);
  if (!p) {
    p = fetch(browser.runtime.getURL(`/rulesets/${rulesetId}.json` as '/'))
      .then((r) => r.json() as Promise<DnrRule[]>)
      .catch(() => []);
    bundledRules.set(rulesetId, p);
  }
  return p;
}

/**
 * Dangerous hosts of the enabled security lists. Where a filter update changes
 * a list's rules, its hosts are worked out again from the bundled rules that
 * stay on and the rules the update adds.
 */
async function enabledThreatHosts(enabled: readonly string[], update: UpdatePayload | null): Promise<Map<string, string[]>> {
  const ids = SECURITY_RULESETS.filter((id) => enabled.includes(id));
  const plan = networkPlan(enabled, update);
  return new Map(
    await Promise.all(
      ids.map(async (id) => {
        if (!plan.applied.includes(id)) return [id, await hostsOf(id)] as const;
        const off = new Set(plan.disabled[id] ?? []);
        const added = plan.rules.filter((r) => plan.origins[r.id]?.[0] === id);
        const rules = [...(await rulesOf(id)).filter((r) => !off.has(r.id)), ...(added as DnrRule[])];
        return [id, blockedHosts(rules)] as const;
      }),
    ),
  );
}

/** Warning rules for the security lists among the `enabled` rulesets, with the filter update in effect. */
export async function syncThreatRules(enabled: readonly string[], update: UpdatePayload | null): Promise<void> {
  const hosts = [...new Set([...(await enabledThreatHosts(enabled, update)).values()].flat())].sort();
  const next = threatRules(hosts);
  const dnr = browser.declarativeNetRequest;
  const current = (await dnr.getDynamicRules()).filter((r) => isThreatRule(r.id));
  const key = (rules: Browser.declarativeNetRequest.Rule[]) =>
    JSON.stringify(rules.map((r) => [r.id, r.condition.requestDomains, r.action.redirect?.regexSubstitution]));
  if (key(current) === key(next)) return;
  await dnr.updateDynamicRules({
    removeRuleIds: Array.from({ length: THREAT_RULE_MAX }, (_, i) => THREAT_RULE_BASE + i),
    addRules: next,
  });
}

/**
 * Whether a sender is the warning page. It may run at the per-session address
 * (`use_dynamic_url`), so the extension's scheme and the path decide.
 */
function isWarningPage(url: string | undefined): boolean {
  try {
    const u = new URL(url ?? '');
    return (u.protocol === 'chrome-extension:' || u.protocol === 'moz-extension:') && u.pathname === WARNING_PAGE;
  } catch {
    return false;
  }
}

/** The “Continue anyway” rule of a tab, if any. */
async function bypassRuleOf(tabId: number) {
  const rules = await browser.declarativeNetRequest.getSessionRules();
  return { rules, rule: rules.find((r) => isThreatBypassRule(r.id) && r.condition.tabIds?.includes(tabId)) };
}

let bypassQueue: Promise<unknown> = Promise.resolve();

/** Lets a tab open `hosts` (and load their resources) despite the warning. */
function allowInTab(tabId: number, hosts: string[]): Promise<void> {
  const job = bypassQueue.then(async () => {
    const { rules, rule } = await bypassRuleOf(tabId);
    // Ids count down from the top of the range, far from tab ids (“Fix this site” tests).
    const used = new Set(rules.map((r) => r.id));
    let id = rule?.id ?? THREAT_BYPASS_RULE_MAX;
    while (!rule && used.has(id)) id--;
    const requestDomains = [...new Set([...(rule?.condition.requestDomains ?? []), ...hosts])].sort();
    await browser.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [id],
      addRules: [{ id, priority: USER_PRIORITY, action: { type: 'allow' }, // The page itself and everything it loads from the host; without `resourceTypes` a rule skips `main_frame`.
      condition: { tabIds: [tabId], requestDomains, resourceTypes: ALL_RESOURCE_TYPES } }],
    });
  });
  bypassQueue = job.catch(() => {});
  return job;
}

/** Answers the warning page: which lists report a site, and “Continue anyway”. */
export function startThreatWarnings(): void {
  browser.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
    if (!isThreatMessage(msg)) return;
    // Only Velum's own warning page, in the top frame of a tab.
    const tabId = sender.tab?.id;
    if (tabId === undefined || sender.frameId !== 0 || sender.id !== browser.runtime.id || !isWarningPage(sender.url)) {
      sendResponse(null);
      return;
    }
    const hostname = httpHostname(msg.url);
    void (async (): Promise<ThreatLookup | boolean> => {
      if (!hostname) return msg.type === 'threat:lookup' ? { lists: [], rulesets: [] } : false;
      const engine = await kv.get<EngineStatus | null>(ENGINE_KEY, null);
      const reported = [...(await enabledThreatHosts(engine?.enabled ?? [], await activeUpdate()))].flatMap(([id, hosts]) => {
        const host = matchesHost(hostname, new Set(hosts));
        return host ? [{ id, host }] : [];
      });
      if (msg.type === 'threat:lookup')
        return {
          lists: reported.map((r) => CATALOG.find((l) => rulesetIdFor(l) === r.id)?.name ?? r.id),
          rulesets: reported.map((r) => r.id),
        };
      // Allow the listed host (it covers its subdomains), not just the one in the address.
      if (!reported.length) return false;
      await allowInTab(tabId, reported.map((r) => r.host));
      return true;
    })().then(sendResponse, () => sendResponse(null));
    return true;
  });

  browser.tabs.onRemoved.addListener((tabId) => {
    bypassQueue = bypassQueue.then(async () => {
      const { rule } = await bypassRuleOf(tabId);
      if (rule) await browser.declarativeNetRequest.updateSessionRules({ removeRuleIds: [rule.id] });
    }).catch(() => {});
  });
}
