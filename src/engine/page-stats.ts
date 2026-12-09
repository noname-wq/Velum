import { browser } from 'wxt/browser';
import { isExtension } from '../platform/ext';
import type { MatchCounts } from './categories';
import { countMatched } from './dnr';

/** Blocked-request counts for the current page of a tab. */
export async function getPageCounts(tabId: number | null): Promise<MatchCounts> {
  if (!isExtension) return { total: 37, ads: 21, trackers: 14, annoyances: 2, other: 0 };
  if (tabId === null) return { total: 0, ads: 0, trackers: 0, annoyances: 0, other: 0 };
  const key = `nav:${tabId}`;
  const since = ((await browser.storage.session.get(key))[key] as number | undefined) ?? 0;
  return countMatched(tabId, since);
}
