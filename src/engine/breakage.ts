/**
 * Breakage hint, background side: collects the signals `breakage-core.ts`
 * decides on.
 *
 * - Reloads: top-level commits with the `reload` transition, per tab and host.
 * - Script errors: `breakage-probe.js` counts them in the page's world and
 *   `breakage-relay.js` passes the counts on (registered in top frames, not on
 *   paused sites, only while the setting is on). Only counts leave the page.
 *
 * State is `hint:<tabId>` in `storage.session`: memory only, gone with the tab.
 */
import { browser } from 'wxt/browser';
import { commitPage, hintKey, isHintKey, recordErrors, type BreakageState } from './breakage-core';
import { excludePatterns } from './host-patterns';
import { webHostname } from './scopes';
import { getSettings } from '../storage/settings';

export type BreakageMessage =
  /** Probe → background: the page's error counts so far. */
  | { type: 'breakage:errors'; errors: number; missing: number }
  /** Popup → background: forget the tab's signals; `dismiss` also hides the hint for the site. */
  | { type: 'breakage:clear'; tabId: number; dismiss?: boolean };

const PROBE_SCRIPT_ID = 'velum-breakage-probe';
const RELAY_SCRIPT_ID = 'velum-breakage-relay';

/**
 * Registers the page probe and its relay (top frames, document_start) on
 * every site except paused ones while the hint is on. They must run before
 * page scripts: the errors that matter most are thrown while the page loads.
 */
export async function syncBreakageProbe(enabled: boolean, pausedHosts: string[]): Promise<void> {
  const ids = [RELAY_SCRIPT_ID, PROBE_SCRIPT_ID];
  const current = await browser.scripting.getRegisteredContentScripts({ ids });
  if (!enabled) {
    if (current.length) await browser.scripting.unregisterContentScripts({ ids: current.map((c) => c.id) });
    return;
  }
  const exclude = excludePatterns(pausedHosts);
  const same = (a: string[] = [], b: string[] = []) => a.length === b.length && a.every((x, i) => x === b[i]);
  if (current.length === ids.length && current.every((c) => same(c.excludeMatches, exclude))) return;
  const common = {
    matches: ['http://*/*', 'https://*/*'],
    excludeMatches: exclude,
    allFrames: false,
    runAt: 'document_start' as const,
    persistAcrossSessions: true,
  };
  if (current.length) await browser.scripting.unregisterContentScripts({ ids: current.map((c) => c.id) });
  await browser.scripting.registerContentScripts([
    { ...common, id: RELAY_SCRIPT_ID, js: ['breakage-relay.js'], world: 'ISOLATED' as const },
    { ...common, id: PROBE_SCRIPT_ID, js: ['breakage-probe.js'], world: 'MAIN' as const },
  ]);
}

// State changes are read-modify-write; run them one at a time.
let ops: Promise<void> = Promise.resolve();
function update(tabId: number, change: (prev: BreakageState | undefined) => BreakageState | null | undefined) {
  ops = ops
    .then(async () => {
      const key = hintKey(tabId);
      const prev = (await browser.storage.session.get(key))[key] as BreakageState | undefined;
      const next = change(prev);
      if (next === prev) return;
      if (next) await browser.storage.session.set({ [key]: next });
      else await browser.storage.session.remove(key);
    })
    .catch((err) => console.error('[velum] breakage hint', err));
  return ops;
}

/** Forgets a tab's signals (“Fix this site” reloads the tab itself). */
export function clearBreakage(tabId: number): Promise<void> {
  return update(tabId, () => null);
}

function isBreakageMessage(msg: unknown): msg is BreakageMessage {
  const m = msg as Partial<BreakageMessage> | null;
  return !!m && (m.type === 'breakage:errors' || m.type === 'breakage:clear');
}

/** Starts collecting. Call once from the background entrypoint. */
export function startBreakageHints(): void {

  browser.webNavigation.onCommitted.addListener((d) => {
    if (d.frameId !== 0) return;
    const host = webHostname(d.url);
    const { tabId } = d;
    const documentId = (d as { documentId?: string }).documentId;
    if (!host) {
      void update(tabId, () => null);
      return;
    }
    // Queued at once, so the page's first error report finds its page.
    void update(tabId, (prev) => commitPage(prev, host, d.transitionType === 'reload', Date.now(), documentId));
    void getSettings().then((settings) => {
      if (!settings.breakageHint) void update(tabId, () => null);
    });
  });

  browser.runtime.onMessage.addListener((msg: unknown, sender) => {
    if (!isBreakageMessage(msg) || sender.id !== browser.runtime.id) return;
    if (msg.type === 'breakage:errors') {
      // From the probe: a content script in the top frame of the page the state belongs to.
      const tabId = sender.tab?.id;
      const host = webHostname(sender.url);
      if (tabId === undefined || sender.frameId !== 0 || !host) return;
      void update(tabId, (prev) => {
        if (!prev || prev.host !== host) return prev;
        if (prev.documentId && sender.documentId && prev.documentId !== sender.documentId) return prev;
        return recordErrors(prev, Number(msg.errors), Number(msg.missing));
      });
      return;
    }
    // From the popup: extension pages only.
    if (!sender.url?.startsWith(browser.runtime.getURL('/')) || typeof msg.tabId !== 'number') return;
    const dismiss = msg.dismiss === true;
    void update(msg.tabId, (prev) =>
      prev && dismiss ? { host: prev.host, reloads: [], errors: 0, missing: 0, dismissed: true } : null,
    );
  });

  browser.tabs.onRemoved.addListener((tabId) => void update(tabId, () => null));

  // Drop signals of tabs that no longer exist (e.g. after the browser restored a session).
  void Promise.all([browser.storage.session.get(null), browser.tabs.query({})]).then(([all, tabs]) => {
    const open = new Set(tabs.map((t) => t.id));
    const stale = Object.keys(all).filter((k) => isHintKey(k) && !open.has(Number(k.slice(5))));
    if (stale.length) void browser.storage.session.remove(stale);
  });
}
