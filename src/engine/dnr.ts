/**
 * Chromium backend: declarativeNetRequest.
 *
 * Dynamic rule id space (Chromium allows 30k dynamic rules):
 *   1            — allowAllRequests for sites where the user paused protection
 *   1000..29999  — reserved: user rules and hot-fix rules (Phase 1+)
 */
import { browser } from 'wxt/browser';
import { emptyCounts, tally, type MatchCounts } from './categories';

export const PAUSED_SITES_RULE_ID = 1;
const ALLOW_PRIORITY = 1_000_000;

export async function syncPausedSites(hosts: string[]): Promise<void> {
  const dnr = browser.declarativeNetRequest;
  await dnr.updateDynamicRules({
    removeRuleIds: [PAUSED_SITES_RULE_ID],
    addRules: hosts.length
      ? [
          {
            id: PAUSED_SITES_RULE_ID,
            priority: ALLOW_PRIORITY,
            action: { type: 'allowAllRequests' },
            condition: { requestDomains: hosts, resourceTypes: ['main_frame', 'sub_frame'] },
          },
        ]
      : [],
  });
}

/** Requests blocked in a tab since `since` (ms epoch). */
export async function countMatched(tabId: number, since: number): Promise<MatchCounts> {
  try {
    const { rulesMatchedInfo } = await browser.declarativeNetRequest.getMatchedRules({
      tabId,
      minTimeStamp: since,
    });
    return tally(
      rulesMatchedInfo
        .filter((m) => m.rule.rulesetId !== '_dynamic' || m.rule.ruleId !== PAUSED_SITES_RULE_ID)
        .map((m) => ({ rulesetId: m.rule.rulesetId, ruleId: m.rule.ruleId })),
    );
  } catch {
    return emptyCounts();
  }
}

export async function enableBadgeCount(enabled: boolean): Promise<void> {
  await browser.declarativeNetRequest.setExtensionActionOptions({
    displayActionCountAsBadgeText: enabled,
  });
}
