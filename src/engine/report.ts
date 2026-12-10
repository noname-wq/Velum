/**
 * Reports to list maintainers: the background side.
 *
 * The zapper runs in the page, so it cannot open extension pages itself. It
 * sends `report:open` with the selectors it hid; the background takes the page
 * address from the sender (never from the message) and opens the report page
 * next to the tab. Nothing leaves the browser here: the report page shows the
 * text and opens the tracker only when the user asks.
 */
import { browser } from 'wxt/browser';
import { CATALOG, rulesetIdFor } from '../lists/catalog';
import { getEnabledLists } from '../lists/state';
import { isSafeSelector } from './zapper-core';
import { MAX_REPORT_SELECTORS, pageAddress, reportRoute } from './report-core';

export interface ReportMessage {
  type: 'report:open';
  /** Selectors hidden with the zapper on this page. */
  selectors: string[];
}

export const isReportMessage = (m: unknown): m is ReportMessage => {
  const msg = m as Partial<ReportMessage> | null;
  return (
    msg?.type === 'report:open' &&
    Array.isArray(msg.selectors) &&
    msg.selectors.length <= MAX_REPORT_SELECTORS &&
    msg.selectors.every((s) => typeof s === 'string' && isSafeSelector(s))
  );
};

/** Lists suggested for a missed element: the enabled ad and annoyance lists that take reports, ads first. */
async function missedLists(): Promise<string[]> {
  const enabled = new Set(await getEnabledLists());
  const order = ['ads', 'regional', 'annoyances'];
  return CATALOG.filter((l) => enabled.has(l.id) && l.report && order.includes(l.category))
    .sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category))
    .map(rulesetIdFor);
}

/** Opens the report page for the zapper. Only top frames of web pages may ask. */
export function startReports(): void {
  browser.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
    if (!isReportMessage(msg)) return;
    const tab = sender.tab;
    if (!tab?.id || sender.frameId !== 0 || sender.id !== browser.runtime.id || !pageAddress(sender.url ?? '')) {
      sendResponse({ ok: false });
      return;
    }
    void (async () => {
      const route = reportRoute({ kind: 'missed', page: sender.url!, lists: await missedLists(), selectors: msg.selectors });
      await browser.tabs.create({
        url: browser.runtime.getURL(`/dashboard.html#/${route}`),
        index: tab.index + 1,
        openerTabId: tab.id,
        windowId: tab.windowId,
      });
      return { ok: true };
    })().then(sendResponse, () => sendResponse({ ok: false }));
    return true;
  });
}
