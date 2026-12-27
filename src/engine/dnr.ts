/**
 * Network rules in declarativeNetRequest form, applied through `net()`: the
 * browser's DNR on Chromium, the blocking `webRequest` engine on Firefox
 * (`webrequest.ts`), which keeps these ids and priorities.
 *
 * Dynamic rule id space (Chromium allows 30k dynamic rules):
 *   1, 7           — sites where the user paused protection: allowAllRequests, and allow for
 *                    the requests their pages make
 *   2, 3, 5, 6     — Strict and Lockdown protection levels (third-party fonts and
 *                    frames; third-party scripts): default and loopback-page rules
 *   100..999       — level rules of sites with level exceptions of their own (`levels-core.ts`)
 *   4              — Global Privacy Control header (`privacy.ts`)
 *   10..29         — clean links: tracking-parameter removal (`privacy.ts`)
 *   30..49         — link unwrapping: tracking redirectors and AMP (`privacy.ts`)
 *   50..59         — malicious-site warning: dangerous hosts → `warning.html` (`threats.ts`)
 *   1000..9999     — filter updates: list rules added or changed since the release (`updates.ts`)
 *   10000..29999   — the user's own filters: “My filters” and subscriptions (`user-filters.ts`)
 *   30000..30999   — redirectors named by the lists' `$urlskip` filters (`url-skip.ts`)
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
import { ALL_RESOURCE_TYPES } from './privacy';
import { emptyCounts, tally, type MatchCounts } from './categories';
import { isBlockingAction } from './match-action';
import { isUpdateRule } from './updates-core';
import { updateRuleOrigins } from './updates-data';
import { isUserRule, USER_RULES_KEY } from './user-filters-ids';
import { LEVEL_RULE_IDS, levelOfRule, levelRules, USER_PRIORITY, type LevelExceptions, type LevelScopes } from './levels-core';

export {
  levelRules,
  LOCKDOWN_RULE_ID,
  STRICT_RULE_ID,
  USER_PRIORITY,
  type LevelExceptions,
  type LevelScopes,
} from './levels-core';
export const PAUSED_SITES_RULE_ID = 1;
export const PAUSED_REQUESTS_RULE_ID = 7;
export const SITE_EXCEPTION_RULE_BASE = 100_000;

export async function syncLevels(scopes: LevelScopes, exceptions: LevelExceptions): Promise<void> {
  const next = levelRules(scopes, exceptions);
  const current = (await net().getDynamicRules()).filter((r) => levelOfRule(r.id) !== null);
  if (JSON.stringify(current.map(({ id, condition }) => [id, condition])) === JSON.stringify(next.map(({ id, condition }) => [id, condition]))) {
    return;
  }
  await net().updateDynamicRules({ removeRuleIds: [...LEVEL_RULE_IDS], addRules: next });
}

/**
 * Rules for paused sites. `allowAllRequests` covers the pages with all their
 * frames, but Chromium applies it a moment after a page starts; the second rule
 * lets the first requests through too. It names no resource types, so it skips
 * pages: a link on a paused site to a dangerous one still gets the warning.
 */
export function pausedSiteRules(hosts: string[]): Browser.declarativeNetRequest.Rule[] {
  if (!hosts.length) return [];
  return [
    {
      id: PAUSED_SITES_RULE_ID,
      priority: USER_PRIORITY,
      action: { type: 'allowAllRequests' },
      condition: { requestDomains: hosts, resourceTypes: ['main_frame', 'sub_frame'] },
    },
    { id: PAUSED_REQUESTS_RULE_ID, priority: USER_PRIORITY, action: { type: 'allow' }, condition: { initiatorDomains: hosts } },
  ];
}

export async function syncPausedSites(hosts: string[]): Promise<void> {
  await net().updateDynamicRules({
    removeRuleIds: [PAUSED_SITES_RULE_ID, PAUSED_REQUESTS_RULE_ID],
    addRules: pausedSiteRules(hosts),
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
 * (`all`), or requests to the given hosts. Not `allowAllRequests` for
 * everything: Chromium applies it to a page a moment after the page starts, so
 * its first requests can still be blocked and the test would blame the site.
 */
export async function setTestRules(tabId: number, test: { all: boolean; hosts: string[] } | null): Promise<void> {
  const rule: Browser.declarativeNetRequest.Rule | null = !test
    ? null
    : test.all
      ? {
          id: tabId,
          priority: USER_PRIORITY,
          action: { type: 'allow' },
          // Without `resourceTypes` a rule skips `main_frame`.
          condition: { tabIds: [tabId], resourceTypes: ALL_RESOURCE_TYPES },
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

export const isLevelRule = (rulesetId: string, ruleId: number) => rulesetId === '_dynamic' && levelOfRule(ruleId) !== null;

/** Firefox: requests blocked in a tab from `since` until before `until` (ms epoch), from the engine's matches. */
export async function countMatched(tabId: number, since: number, until = Infinity): Promise<MatchCounts> {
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
        .filter((m) => m.timeStamp < until)
        // Exceptions and header rules match too, but block nothing.
        .filter((m) => isBlockingAction((m as { action?: string }).action ?? 'block'))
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
