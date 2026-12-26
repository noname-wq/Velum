/**
 * Pop-up filters, background side: closes tabs that pages open to addresses
 * matched by a `$popup` filter. See `popups-core.ts` for the filters.
 *
 * A tab is watched from the moment a page opens it. While nothing has loaded
 * in it yet, every address it requests is checked (a blank tab sent on by the
 * opener, server redirects); once a page has loaded, only where that page goes
 * by itself, before the user has touched it, and not for longer than
 * `WATCH_MS`. The request may already have left: the tab is closed, not kept
 * from opening.
 *
 * Kept whatever the filters say: links the user clicked, and what the user's
 * own choices let through (`keptByUser`). Works at every protection level,
 * since it blocks something and does not change the page.
 *
 * Nothing is stored: the watch list lives in memory for a few seconds. The
 * closed tab is shown in the opener's request log.
 */
import { browser } from 'wxt/browser';
import { getFix } from './fix';
import { testPlan } from './fix-core';
import { USES_WEBREQUEST, net } from './net';
import { keptByUser, matchPopup, popupFile, sameAddress, type PopupSource, type SourcedPopupRule } from './popups-core';
import { logPopup } from './request-log';
import { patchPopups } from './updates-core';
import { listPatch, onUpdateChange } from './updates-data';
import { ENGINE_KEY, type EngineStatus } from './rulesets';
import { webHostname } from './scopes';
import { activeUserView } from './user-filters-data';
import { notePopup } from './webrequest';
import { kv } from '../platform/ext';
import { getSites } from '../storage/settings';

/** How long after it opened a tab may still redirect to an ad. */
const WATCH_MS = 10_000;
/** Longest wait for the opener to say what the user clicked. */
const CLICK_MS = 500;

interface OpenedTab {
  openerTabId: number;
  openerFrameId: number;
  /** Hosts of the opener's page and of the frame that opened the tab; null when it is not a web page. */
  opener: Promise<{ page: string; hosts: string[] } | null>;
  /** First web address the tab was sent to: what a clicked link would point at. */
  first?: string;
  checked: Set<string>;
  /** A page has loaded in the tab. */
  landed: boolean;
  closed: boolean;
}

const opened = new Map<number, OpenedTab>();
/** Page requests of tabs not known to be opened by a page (yet): the two events come in either order. */
const early = new Map<number, string[]>();

// ── Filters ─────────────────────────────────────────────────────────────────
const lists = new Map<string, Promise<SourcedPopupRule[]>>();
onUpdateChange(() => lists.clear());

/** The pop-up filters of a list: `popups/<rulesetId>.json`, if it has any, with the filter update in effect applied. */
function popupsOf(rulesetId: string): Promise<SourcedPopupRule[]> {
  let p = lists.get(rulesetId);
  if (!p) {
    p = fetch(browser.runtime.getURL(popupFile(rulesetId) as '/'))
      .then((r) => (r.ok ? (r.json() as Promise<SourcedPopupRule[]>) : []))
      .catch((): SourcedPopupRule[] => [])
      .then(async (bundled) => patchPopups(bundled, (await listPatch(rulesetId))?.popups));
    lists.set(rulesetId, p);
  }
  return p;
}

/** Pop-up filters in effect: the user's sources and the enabled lists. */
async function popupSources(): Promise<PopupSource[]> {
  const [engine, user] = await Promise.all([kv.get<EngineStatus | null>(ENGINE_KEY, null), activeUserView()]);
  const enabled = await Promise.all((engine?.enabled ?? []).map(async (rulesetId) => ({ rulesetId, rules: await popupsOf(rulesetId) })));
  return [...user.sources.map(({ rulesetId, data }) => ({ rulesetId, rules: data.popups ?? [] })), ...enabled].filter((s) => s.rules.length);
}

// ── The opener ──────────────────────────────────────────────────────────────
async function openerOf(tabId: number, frameId: number): Promise<{ page: string; hosts: string[] } | null> {
  const hostOf = (id: number) =>
    browser.webNavigation.getFrame({ tabId, frameId: id }).then((f) => webHostname(f?.url), () => null);
  const [page, frame] = await Promise.all([hostOf(0), frameId ? hostOf(frameId) : null]);
  return page ? { page, hosts: [...new Set([page, ...(frame ? [frame] : [])])] } : null;
}

/**
 * Whether the tab is a link the user clicked: the opener's focused element, or
 * the one under the pointer, is a link to the tab's first address. Scripts that
 * open ads on any click open another address. Asked only once a filter has
 * matched, so pages carry no extra script.
 */
async function clickedLink(tab: OpenedTab): Promise<boolean> {
  if (!tab.first) return false;
  const links = browser.scripting
    .executeScript({
      target: { tabId: tab.openerTabId, frameIds: [tab.openerFrameId] },
      injectImmediately: true, // the page may still be loading
      func: () => {
        let el: Element | null | undefined = document.activeElement;
        while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
        return [el?.closest('a, area'), ...document.querySelectorAll('a:hover, area:hover')].flatMap((link) =>
          link instanceof HTMLAnchorElement || link instanceof HTMLAreaElement ? [link.href] : [],
        );
      },
    })
    .then(([r]) => (Array.isArray(r?.result) ? (r.result as string[]) : []), () => []);
  const hrefs = await Promise.race([links, new Promise<string[]>((resolve) => setTimeout(() => resolve([]), CLICK_MS))]);
  return hrefs.some((href) => sameAddress(href, tab.first!));
}

/**
 * Whether the page in an opened tab is leaving for `url` by itself: the user has
 * not clicked or typed in it. False when the next page has already replaced it.
 */
async function leavesByItself(tabId: number, url: string): Promise<boolean> {
  const [r] = await browser.scripting
    .executeScript({
      target: { tabId },
      injectImmediately: true, // pages that only pass on to an ad leave before they have loaded
      func: () => ({ url: location.href, used: navigator.userActivation?.hasBeenActive ?? true }),
    })
    .catch(() => []);
  const page = r?.result as { url: string; used: boolean } | undefined;
  return !!page && !page.used && !sameAddress(page.url, url);
}

// ── Checking a tab ──────────────────────────────────────────────────────────
async function check(tabId: number, tab: OpenedTab, url: string): Promise<void> {
  const host = webHostname(url);
  if (!host || tab.checked.has(url)) return;
  tab.first ??= url;
  tab.checked.add(url);
  const openedAt = Date.now();
  const opener = await tab.opener;
  if (!opener) return;
  const match = matchPopup(url, opener.hosts, await popupSources());
  if (match?.action !== 'block') return;
  const [sites, fix] = await Promise.all([getSites(), getFix(tab.openerTabId)]);
  if (keptByUser(host, opener.page, sites, fix && testPlan(fix))) return;
  if (await clickedLink(tab)) return;
  if (tab.closed) return;
  tab.closed = true;
  opened.delete(tabId);
  await browser.tabs.remove(tabId);
  logPopup(tab.openerTabId, {
    id: `popup:${tabId}`,
    t: openedAt,
    url,
    initiator: opener.hosts.at(-1)!,
    frameId: tab.openerFrameId,
    rule: { rulesetId: match.rulesetId, ruleId: match.ruleId, at: openedAt, popup: match.filter },
  });
  // Firefox counts from the engine's matches, Chromium from the log.
  if (USES_WEBREQUEST) notePopup(tab.openerTabId, match.rulesetId, openedAt);
  else await net().setExtensionActionOptions({ tabUpdate: { tabId: tab.openerTabId, increment: 1 } }).catch(() => {});
}

const checkTab = (tabId: number, tab: OpenedTab, url: string) =>
  void check(tabId, tab, url).catch((err) => console.error('[velum] pop-up', err));

/** Starts watching the tabs that pages open. Call once from the background entrypoint. */
export function startPopupFilters(): void {
  browser.webNavigation.onCreatedNavigationTarget?.addListener((d) => {
    const tab: OpenedTab = {
      openerTabId: d.sourceTabId,
      openerFrameId: d.sourceFrameId,
      opener: openerOf(d.sourceTabId, d.sourceFrameId),
      checked: new Set(),
      landed: false,
      closed: false,
    };
    opened.set(d.tabId, tab);
    setTimeout(() => {
      if (opened.get(d.tabId) === tab) opened.delete(d.tabId);
    }, WATCH_MS);
    for (const url of new Set([d.url, ...(early.get(d.tabId) ?? [])])) checkTab(d.tabId, tab, url);
    early.delete(d.tabId);
  });

  browser.webRequest.onBeforeRequest.addListener(
    (d) => {
      const tab = opened.get(d.tabId);
      if (tab) {
        if (!tab.landed) checkTab(d.tabId, tab, d.url);
        // Addresses the user types have no page behind them.
        else if ((d as { originUrl?: string }).originUrl ?? (d as { initiator?: string }).initiator) {
          void leavesByItself(d.tabId, d.url).then((itself) => {
            if (itself) checkTab(d.tabId, tab, d.url);
            else if (opened.get(d.tabId) === tab) opened.delete(d.tabId);
          });
        }
      } else if (d.tabId >= 0) {
        const urls = early.get(d.tabId);
        if (urls) urls.push(d.url);
        else {
          early.set(d.tabId, [d.url]);
          setTimeout(() => early.delete(d.tabId), 1000);
        }
      }
      return undefined;
    },
    { urls: ['http://*/*', 'https://*/*'], types: ['main_frame'] },
  );

  browser.webNavigation.onCommitted.addListener((d) => {
    const tab = d.frameId === 0 ? opened.get(d.tabId) : undefined;
    if (!tab || !webHostname(d.url)) return;
    // From here on the user may be using the page (`leavesByItself`).
    if (!tab.landed) checkTab(d.tabId, tab, d.url);
    tab.landed = true;
  });

  browser.tabs.onRemoved.addListener((tabId) => {
    opened.delete(tabId);
    early.delete(tabId);
  });
}
