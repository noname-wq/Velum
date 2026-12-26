/**
 * Cookie banners in the request log, background side: keeps what auto-reject
 * reports about a page's banners in `consent:<tabId>` (`storage.session`:
 * memory only, gone with the page or the tab). Read by `page-activity.ts`.
 */
import { browser } from 'wxt/browser';
import { consentKey, isConsentKey, isConsentMessage, recordConsent, type ConsentState } from './consent-log-core';
import { webHostname } from './scopes';

// State changes are read-modify-write; run them one at a time.
let ops: Promise<void> = Promise.resolve();
function update(tabId: number, change: (prev: ConsentState | undefined) => ConsentState | null | undefined): void {
  ops = ops
    .then(async () => {
      const key = consentKey(tabId);
      const prev = (await browser.storage.session.get(key))[key] as ConsentState | undefined;
      const next = change(prev);
      if (next === prev) return;
      if (next) await browser.storage.session.set({ [key]: next });
      else if (prev) await browser.storage.session.remove(key);
    })
    .catch((err) => console.error('[velum] cookie banner log', err));
}

/** Main-frame document of each tab, so a report of a page just left is not filed under the new one. */
const documents = new Map<number, string>();

/** Starts recording. Call once from the background entrypoint. */
export function startConsentLog(): void {
  browser.webNavigation.onCommitted.addListener((d) => {
    if (d.frameId !== 0) return;
    const { documentId } = d as { documentId?: string };
    if (documentId) documents.set(d.tabId, documentId);
    else documents.delete(d.tabId);
    // Queued at once, so the new page's first report comes after it.
    update(d.tabId, () => null);
  });

  browser.runtime.onMessage.addListener((msg: unknown, sender) => {
    if (!isConsentMessage(msg) || sender.id !== browser.runtime.id) return;
    const tabId = sender.tab?.id;
    const host = webHostname(sender.url);
    if (tabId === undefined || !host) return;
    const frameId = sender.frameId ?? 0;
    const { cmp, outcome } = msg;
    const page = documents.get(tabId);
    if (frameId === 0 && page && sender.documentId && page !== sender.documentId) return;
    update(tabId, (prev) => {
      const state = prev ?? { hits: [] };
      const next = recordConsent(state, { cmp, outcome, frameId, host });
      return next === state ? prev : next;
    });
  });

  browser.tabs.onRemoved.addListener((tabId) => {
    documents.delete(tabId);
    update(tabId, () => null);
  });

  // Drop records of tabs that no longer exist (e.g. after the browser restored a session).
  void Promise.all([browser.storage.session.get(null), browser.tabs.query({})]).then(([all, tabs]) => {
    const open = new Set(tabs.map((t) => t.id));
    const stale = Object.keys(all).filter((k) => isConsentKey(k) && !open.has(Number(k.slice(8))));
    if (stale.length) void browser.storage.session.remove(stale);
  });
}
