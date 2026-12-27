/**
 * Private (incognito) windows, where Velum runs only if the user lets it.
 * What happens there must never reach the disk: no privacy report, no lifetime
 * counters. Logs and signals in `storage.session` are memory only and stay.
 */
import { browser } from 'wxt/browser';

/** Whether a tab is in a private window. A tab that cannot be asked any more counts as private. */
export const isPrivateTab = async (tabId: number): Promise<boolean> =>
  (await browser.tabs.get(tabId).catch(() => null))?.incognito !== false;
