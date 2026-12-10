/**
 * Network rules in declarativeNetRequest form, applied through `net()`: the
 * browser's DNR on Chromium, the blocking `webRequest` engine on Firefox
 * (`webrequest.ts`), which keeps these ids and priorities.
 *
 * Dynamic rule id space (Chromium allows 30k dynamic rules):
 *   1              — allowAllRequests for sites where the user paused protection
 *   2, 3           — Strict and Lockdown protection levels (third-party fonts and
 *                    frames; third-party scripts)
 *   4              — Global Privacy Control header (`privacy.ts`)
 *   10..29         — clean links: tracking-parameter removal (`privacy.ts`)
 *   30..49         — link unwrapping: tracking redirectors and AMP (`privacy.ts`)
 *   50..59         — malicious-site warning: dangerous hosts → `warning.html` (`threats.ts`)
 *   1000..9999     — filter updates: list rules added or changed since the release (`updates.ts`)
 *   10000..29999   — the user's own filters: “My filters” and subscriptions (`user-filters.ts`)
 *   100000 + n     — per-site exceptions made with “Fix this site” (one rule per site)
 *
 * Session rules (cleared when the browser quits) hold the temporary
 * exceptions of a running “Fix this site” test, scoped to one tab with
 * `tabIds`; their id is the tab id. “Continue anyway” on the malicious-site
 * warning adds a session `allow` rule per tab, with ids from 2^31 - 1 down; “Continue anyway” on the
 * unwrap page adds one per tab from 2_099_999_999 down.
 */
import { browser } from 'wxt/browser';
import { net } from './net';
import { emptyCounts, tally, type MatchCounts } from './categories';
import type { HostScope } from '../storage/settings';
import { isUpdateRule } from './updates-core';
import { updateRuleOrigins } from './updates-data';
import { isUserRule, USER_RULES_KEY } from './user-filters-ids';

export const PAUSED_SITES_RULE_ID = 1;
export const STRICT_RULE_ID = 2;
export const LOCKDOWN_RULE_ID = 3;
export const SITE_EXCEPTION_RULE_BASE = 100_000;
/**
 * Above every static rule: the list compiler gives `$important` filters
 * priorities just over 1,000,000. A pause or an exception the user asked for
 * must win over them too.
 */
export const USER_PRIORITY = 10_000_000;

/** Where the Strict and Lockdown levels apply (see `profileScope`). */
export interface LevelScopes {
  strict: HostScope;
  lockdown: HostScope;
}

/**
 * Protection-level rules. They block below `USER_PRIORITY`, so exceptions
 * made with “Fix this site” still win, and above every list rule, so a list's
 * own exceptions do not undo a level the user chose.
 */
export function levelRules(scopes: LevelScopes): Browser.declarativeNetRequest.Rule[] {
  const rule = (id: number, scope: HostScope, resourceTypes: `${Browser.declarativeNetRequest.ResourceType}`[]) => {
    if (!scope.all && !scope.hosts.length) return [];
    const sites = scope.all
      ? scope.hosts.length ? { excludedInitiatorDomains: scope.hosts } : {}
      : { initiatorDomains: scope.hosts };
    return [{
      id,
      priority: USER_PRIORITY - 1,
      action: { type: 'block' },
      condition: { domainType: 'thirdParty', resourceTypes, ...sites },
    } as Browser.declarativeNetRequest.Rule];
  };
  return [
    ...rule(STRICT_RULE_ID, scopes.strict, ['font', 'sub_frame']),
    ...rule(LOCKDOWN_RULE_ID, scopes.lockdown, ['script']),
  ];
}

export async function syncLevels(scopes: LevelScopes): Promise<void> {
  await net().updateDynamicRules({
    removeRuleIds: [STRICT_RULE_ID, LOCKDOWN_RULE_ID],
    addRules: levelRules(scopes),
  });
}

export async function syncPausedSites(hosts: string[]): Promise<void> {
  const dnr = net();
  await dnr.updateDynamicRules({
    removeRuleIds: [PAUSED_SITES_RULE_ID],
    addRules: hosts.length
      ? [
          {
            id: PAUSED_SITES_RULE_ID,
            priority: USER_PRIORITY,
            action: { type: 'allowAllRequests' },
            condition: { requestDomains: hosts, resourceTypes: ['main_frame', 'sub_frame'] },
          },
        ]
      : [],
  });
}

/** site → request hosts allowed on it. */
export type SiteAllowances = Record<string, string[]>;

/** Dynamic rules for per-site exceptions: requests to `hosts` made by pages of `site`. */
export function siteExceptionRules(allow: SiteAllowances): Browser.declarativeNetRequest.Rule[] {
  return Object.entries(allow)
    .filter(([, hosts]) => hosts.length)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([site, hosts], i) => ({
      id: SITE_EXCEPTION_RULE_BASE + i,
      priority: USER_PRIORITY,
      action: { type: 'allow' },
      condition: { requestDomains: [...hosts].sort(), initiatorDomains: [site] },
    }));
}

export async function syncSiteExceptions(allow: SiteAllowances): Promise<void> {
  const dnr = net();
  const current = (await dnr.getDynamicRules()).filter((r) => r.id >= SITE_EXCEPTION_RULE_BASE);
  const next = siteExceptionRules(allow);
  const same = JSON.stringify(current.map(({ id, condition }) => [id, condition.requestDomains, condition.initiatorDomains])) ===
    JSON.stringify(next.map(({ id, condition }) => [id, condition.requestDomains, condition.initiatorDomains]));
  if (same) return;
  await dnr.updateDynamicRules({ removeRuleIds: current.map((r) => r.id), addRules: next });
}

/**
 * Temporary exceptions for a “Fix this site” test in one tab: everything
 * (`all`), or requests to the given hosts.
 */
export async function setTestRules(tabId: number, test: { all: boolean; hosts: string[] } | null): Promise<void> {
  const rule: Browser.declarativeNetRequest.Rule | null = !test
    ? null
    : test.all
      ? {
          id: tabId,
          priority: USER_PRIORITY,
          action: { type: 'allowAllRequests' },
          condition: { tabIds: [tabId], resourceTypes: ['main_frame', 'sub_frame'] },
        }
      : test.hosts.length
        ? {
            id: tabId,
            priority: USER_PRIORITY,
            action: { type: 'allow' },
            condition: { tabIds: [tabId], requestDomains: test.hosts },
          }
        : null;
  await net().updateSessionRules({ removeRuleIds: [tabId], addRules: rule ? [rule] : [] });
}

export const isLevelRule = (rulesetId: string, ruleId: number) =>
  rulesetId === '_dynamic' && (ruleId === STRICT_RULE_ID || ruleId === LOCKDOWN_RULE_ID);

/** Requests blocked in a tab since `since` (ms epoch). */
export async function countMatched(tabId: number, since: number): Promise<MatchCounts> {
  try {
    const [{ rulesMatchedInfo }, origins, userOrigins] = await Promise.all([
      net().getMatchedRules({ tabId, minTimeStamp: since }),
      updateRuleOrigins(),
      browser.storage.local.get(USER_RULES_KEY).then((r) => (r[USER_RULES_KEY] ?? {}) as Record<number, [string, string]>),
    ]);
    const originOf = (rulesetId: string, ruleId: number) => {
      if (rulesetId !== '_dynamic') return rulesetId;
      if (isUpdateRule(ruleId)) return origins[ruleId]?.[0] ?? rulesetId;
      if (isUserRule(ruleId)) return userOrigins[ruleId]?.[0] ?? rulesetId;
      return rulesetId;
    };
    return tally(
      rulesMatchedInfo
        // Filter-update rules count for the list they came from, the user's rules for their source.
        .map((m) => ({ rulesetId: originOf(m.rule.rulesetId, m.rule.ruleId), ruleId: m.rule.ruleId }))
        // Velum's own allow rules (pause, exceptions, tests) are not blocks; its level rules are.
        .filter((m) => !m.rulesetId.startsWith('_') || isLevelRule(m.rulesetId, m.ruleId)),
    );
  } catch {
    return emptyCounts();
  }
}

export async function enableBadgeCount(enabled: boolean): Promise<void> {
  await net().setExtensionActionOptions({
    displayActionCountAsBadgeText: enabled,
  });
}
