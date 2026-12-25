import { browser } from 'wxt/browser';
import { isExtension } from '../platform/ext';
import type { MatchCounts } from './categories';
import { countMatched } from './dnr';
import { USES_WEBREQUEST } from './net';
import { countBlocks, logKey, type TabLog } from './request-log-core';

const EMPTY: MatchCounts = { total: 0, ads: 0, trackers: 0, annoyances: 0, other: 0 };

/**
 * Firefox: the popup asks the background, which holds the matched rules
 * (`webrequest.ts`). Accepted only from Velum's own pages.
 */
export interface PageCountsMessage {
  type: 'page:counts';
  tabId: number;
}

export const isPageCountsMessage = (msg: unknown): msg is PageCountsMessage =>
  typeof msg === 'object' && msg !== null && (msg as { type?: unknown }).type === 'page:counts' &&
  Number.isInteger((msg as { tabId?: unknown }).tabId);

/**
 * Counts for the current page of a tab. Chromium: from the request log, since
 * reading the matched rules is limited to 20 calls in 10 minutes. Firefox: the
 * engine's matches since the last top-level navigation (`nav:<tabId>`).
 */
export async function countPage(tabId: number): Promise<MatchCounts> {
  if (!USES_WEBREQUEST) {
    const log = (await browser.storage.session.get(logKey(tabId)))[logKey(tabId)] as TabLog | undefined;
    return log ? countBlocks(log) : EMPTY;
  }
  const key = `nav:${tabId}`;
  const since = ((await browser.storage.session.get(key))[key] as number | undefined) ?? 0;
  return countMatched(tabId, since);
}

/** Blocked-request counts for the current page of a tab. */
export async function getPageCounts(tabId: number | null): Promise<MatchCounts> {
  if (!isExtension) return { total: 37, ads: 21, trackers: 14, annoyances: 2, other: 0 };
  if (tabId === null) return EMPTY;
  if (USES_WEBREQUEST) {
    const msg: PageCountsMessage = { type: 'page:counts', tabId };
    return ((await browser.runtime.sendMessage(msg).catch(() => null)) as MatchCounts | null) ?? EMPTY;
  }
  return countPage(tabId);
}
