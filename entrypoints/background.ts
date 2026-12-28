import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { countMatched, enableBadgeCount, syncLevels, syncPausedSites, syncSiteExceptions } from '@/src/engine/dnr';
import { ENGINE_KEY, syncRulesets, type EngineStatus } from '@/src/engine/rulesets';
import {
  injectLazyGeneric,
  injectProcedural,
  injectSpecific,
  injectUserCosmetics,
  isGenericMessage,
  syncGenericCosmetics,
} from '@/src/engine/cosmetic';
import { inScope, scriptletFrame } from '@/src/engine/host-patterns';
import { injectEntityScriptlets, injectScriptletCalls, syncScriptlets } from '@/src/engine/scriptlets';
import { refreshUserFilters, startUserFilters, syncUserFilterRules } from '@/src/engine/user-filters';
import { activeUserView } from '@/src/engine/user-filters-data';
import { syncTweakScripts } from '@/src/engine/tweaks';
import { isUserDataKey, USER_FILTERS_KEY } from '@/src/engine/user-filters-core';
import { currentUpdate, scheduleUpdateChecks, startFilterUpdates, syncUpdateRules } from '@/src/engine/updates';
import { UPDATE_KEY } from '@/src/engine/updates-data';
import { namedLog, startRequestLog } from '@/src/engine/request-log';
import { USES_WEBREQUEST } from '@/src/engine/net';
import { countPage, isPageCountsMessage } from '@/src/engine/page-stats';
import { startLogRelay } from '@/src/engine/request-log-relay';
import { setCnameUncloaking, startWebRequestEngine } from '@/src/engine/webrequest';
import { startFixFlow } from '@/src/engine/fix';
import { startHtmlFilters, syncHtmlFilters } from '@/src/engine/html-filter';
import { startQuickActions, syncContextMenu } from '@/src/engine/quick-actions';
import { startBreakageHints, syncBreakageProbe } from '@/src/engine/breakage';
import { usePublicSuffixes } from '@/src/engine/public-suffixes';
import { startPopupFilters } from '@/src/engine/popups';
import { startPauses } from '@/src/engine/pauses';
import { syncOnStart } from '@/src/engine/start';
import { hidingLists, pageScopes, webHostname } from '@/src/engine/scopes';
import { startConsentLog } from '@/src/engine/consent-log';
import { autoRejectRules, injectAutoReject, startAutoReject } from '@/src/engine/auto-reject';
import { injectUserHiding, startZapper } from '@/src/engine/zapper';
import { startReports } from '@/src/engine/report';
import { startModifiers, syncModifiers } from '@/src/engine/modifiers';
import { startUnwrapBypass, syncGpcScript, syncPrivacyRules } from '@/src/engine/privacy';
import { isSkippedBy, syncUrlSkips } from '@/src/engine/url-skip';
import { syncLeakSettings } from '@/src/engine/leaks';
import { startInsights, syncInsights } from '@/src/engine/insights';
import { startThreatWarnings, syncThreatRules } from '@/src/engine/threats';
import { CONSENT_RULESETS } from '@/src/lists/catalog';
import {
  atLeast,
  DEFAULT_STATS,
  getSettings,
  getSites,
  getStats,
  KEYS,
  levelExceptions,
  pausedHosts,
  profileScope,
  type GlobalSettings,
  type HostScope,
  type SiteSettings,
} from '@/src/storage/settings';
import { isAndroid, kv } from '@/src/platform/ext';
import { startSync } from '@/src/storage/sync';

const navKey = (tabId: number) => `nav:${tabId}`;

/** Where the Strict and Lockdown levels add their blocks. */
const levelScopes = (sites: Record<string, SiteSettings>, settings: GlobalSettings) => ({
  strict: profileScope(sites, settings.defaultProfile, (p) => atLeast(p, 'strict')),
  lockdown: profileScope(sites, settings.defaultProfile, (p) => atLeast(p, 'lockdown')),
});

/** Hostname of the page in a tab's main frame. */
async function mainFrameHostname(tabId: number): Promise<string | null> {
  const frame = await browser.webNavigation.getFrame({ tabId, frameId: 0 }).catch(() => null);
  return webHostname(frame?.url);
}

/**
 * Auto-reject rules for a committed frame, or null when auto-reject does not
 * run there. It follows the site in the address bar, so a consent frame from
 * another host is left alone on a paused or excluded site.
 */
async function rejectRulesFor(scope: HostScope, tabId: number, frameId: number, hostname: string, url: string) {
  if (!scope.all && !scope.hosts.length) return null;
  const site = frameId === 0 ? hostname : await mainFrameHostname(tabId);
  return site && inScope(site, scope) ? autoRejectRules(url, frameId === 0) : null;
}

/** The site in the address bar of a frame's tab. */
const siteOfFrame = async (tabId: number, frameId: number, hostname: string) =>
  (frameId === 0 ? null : await mainFrameHostname(tabId)) ?? hostname;

const siteAllowances = (sites: Record<string, SiteSettings>) =>
  Object.fromEntries(Object.entries(sites).flatMap(([host, s]) => (s.allow?.length ? [[host, s.allow]] : [])));

export default defineBackground(() => {
  usePublicSuffixes();
  // Firefox: Velum's own blocking `webRequest` engine applies the network rules.
  // Its listeners go first, so requests at browser start wait for the rules.
  if (USES_WEBREQUEST) {
    startWebRequestEngine();
    startHtmlFilters();
    startModifiers();
  }

  // ── Serialised jobs ───────────────────────────────────────────────────────
  // Engine syncs and stats updates are read-modify-write; run them one at a time.
  let queue: Promise<void> = Promise.resolve();
  const enqueue = (label: string, job: () => Promise<void>) => {
    queue = queue.then(job).catch((err) => console.error(`[velum] ${label}`, err));
  };

  async function syncEngine() {
    const [settings, sites] = await Promise.all([getSettings(), getSites()]);
    const engine = await syncRulesets();
    // A stored filter update applies to this build only, and only while updates are on.
    const update = await currentUpdate(settings.filterUpdates);
    // Content scripts depend only on the enabled rulesets; don't hold them up behind the rules below.
    void scheduleContentScripts();
    if (USES_WEBREQUEST) setCnameUncloaking(settings.uncloakCname);
    await Promise.all([
      syncUpdateRules(engine.enabled, update),
      syncUserFilterRules(),
      scheduleUpdateChecks(settings.filterUpdates),
      syncThreatRules(engine.enabled, update),
      syncPausedSites(pausedHosts(sites)),
      syncSiteExceptions(siteAllowances(sites)),
      syncLevels(levelScopes(sites, settings), levelExceptions(sites, settings)),
      syncUrlSkips(engine.enabled, settings.unwrapLinks),
      syncPrivacyRules({ cleanLinks: settings.cleanLinks, unwrapLinks: settings.unwrapLinks, gpc: settings.gpc }),
      syncGpcScript(settings.gpc, pausedHosts(sites)),
      syncBreakageProbe(settings.breakageHint, pausedHosts(sites)),
      syncInsights(settings.privacyReport),
      syncContextMenu(settings),
      syncLeakSettings({ blockPings: settings.blockPings, webrtcProxyOnly: settings.webrtcProxyOnly }),
      enableBadgeCount(settings.showBadgeCount),
      // Firefox's MV2 build has `browserAction` instead of `action`.
      (browser.action ?? (browser as unknown as { browserAction: typeof browser.action }).browserAction).setBadgeBackgroundColor({
        color: '#5b45d6',
      }),
    ]);
  }

  // Content-script registration (generic CSS, scriptlets) takes seconds when
  // many patterns change, and the browser processes it serially. It runs in
  // its own queue, coalesced to the latest state, so ruleset changes and
  // per-site pausing in DNR are never held up behind it.
  // Resolves once registrations reflect the state at the time of the call.
  let scriptsQueue: Promise<void> = Promise.resolve();
  let scriptsPending: Promise<void> | null = null;
  function scheduleContentScripts(): Promise<void> {
    if (scriptsPending) return scriptsPending;
    const job = scriptsQueue
      .then(async () => {
        scriptsPending = null;
        const [engine, sites, settings] = await Promise.all([
          kv.get<EngineStatus | null>(ENGINE_KEY, null),
          getSites(),
          getSettings(),
        ]);
        const enabled = engine?.enabled ?? [];
        const [scope, user] = await Promise.all([pageScopes(sites, settings), activeUserView()]);
        await Promise.all([
          syncGenericCosmetics(enabled, scope.cosmetics, user),
          syncScriptlets(enabled, scope.scriptlets, settings.clipboardGuard),
          syncTweakScripts(settings.tweaks, scope.scriptlets),
          USES_WEBREQUEST ? syncHtmlFilters(enabled) : null,
          USES_WEBREQUEST ? syncModifiers(enabled) : null,
        ]);
      })
      .catch((err) => console.error('[velum] content scripts', err));
    scriptsPending = job;
    scriptsQueue = job;
    return job;
  }

  browser.runtime.onInstalled.addListener(({ reason }) => {
    enqueue('sync', syncEngine);
    if (reason === 'install') {
      void kv.set(KEYS.stats, { ...DEFAULT_STATS, since: Date.now() });
      void browser.tabs.create({ url: browser.runtime.getURL('/dashboard.html#/welcome') });
    }
  });
  // Browser start, and the extension switched back on (which fires no event).
  enqueue('start', () => syncOnStart(syncEngine));
  // Wakes the background when the browser starts; the line above does the rest.
  browser.runtime.onStartup.addListener(() => {});

  kv.watch((changes) => {
    // Settings hold the default protection level, which shapes rules and content scripts.
    // The user's filters add rules, change scopes and may need `generic.js`.
    const userFilters = Object.keys(changes).some((k) => k === USER_FILTERS_KEY || isUserDataKey(k));
    if (KEYS.sites in changes || KEYS.lists in changes || KEYS.settings in changes || UPDATE_KEY in changes || userFilters) {
      enqueue('sync', syncEngine);
    }
    // A subscription added or switched on is compiled at once (where the background can).
    if (USER_FILTERS_KEY in changes) void refreshUserFilters();
  });

  startPauses();

  // ── The user's own filters (“My filters”, subscriptions) ──────────────────
  void startUserFilters();

  // ── Sync through the browser account (opt-in; pushes and pulls in the queue) ─
  // Firefox for Android keeps `storage.sync` on the device, so there is nothing to sync with.
  if (!isAndroid) startSync(enqueue);

  // ── Filter updates between releases (regular check, “Check now”) ────────────
  startFilterUpdates((job) => {
    enqueue('filter updates', job);
    return queue;
  });

  // ── Request log (per-tab timeline, session storage only) ──────────────────
  startRequestLog();

  // ── Tabs that pages open (`$popup` filters) ───────────────────────────────
  startPopupFilters();

  // ── Fix this site (bisection with temporary, tab-scoped exceptions) ───────
  startFixFlow(scheduleContentScripts, namedLog);

  // ── Breakage hint (reloads and script errors, session storage only) ───────
  startBreakageHints();
  startInsights();

  // ── Malicious-site warning (“Continue anyway” from the warning page) ──────
  startThreatWarnings();
  startUnwrapBypass(isSkippedBy);

  // ── Element zapper (the user's own hiding rules, per site) ────────────────
  startZapper();
  startReports();

  // ── Keyboard shortcuts and the right-click menu ───────────────────────────
  startQuickActions(async () => {
    enqueue('quick action', syncEngine);
    await queue;
    await scheduleContentScripts();
  });

  // ── Cookie banners: automatic “reject all”, then hide ─────────────────────
  // Once auto-reject is done with a frame, apply the cookie-notice hiding held back for it.
  startConsentLog();
  startAutoReject((frame, url) => {
    void (async () => {
      const hostname = webHostname(url);
      if (!hostname) return;
      const [engine, sites, settings] = await Promise.all([
        kv.get<EngineStatus | null>(ENGINE_KEY, null),
        getSites(),
        getSettings(),
      ]);
      const held = (engine?.enabled ?? []).filter((id) => CONSENT_RULESETS.includes(id));
      const scope = await pageScopes(sites, settings);
      if (!held.length || !inScope(hostname, scope.cosmetics)) return;
      if (!inScope(await siteOfFrame(frame.tabId, frame.frameId, hostname), scope.consentHiding)) return;
      await Promise.all([injectSpecific(frame, hostname, held), injectProcedural(frame, hostname, held)]);
    })();
  });

  // ── Site-specific cosmetic filters, injected scriptlets, cookie auto-reject ──
  browser.webNavigation.onCommitted.addListener(({ tabId, frameId, parentFrameId, documentId, url }) => {
    const hostname = webHostname(url);
    // A page without a web address is not Velum's to change; a frame like that may be inside a site's page.
    if (!hostname && !(parentFrameId >= 0)) return;
    void (async () => {
      const [engine, sites, settings, frames] = await Promise.all([
        kv.get<EngineStatus | null>(ENGINE_KEY, null),
        getSites(),
        getSettings(),
        parentFrameId >= 0 ? browser.webNavigation.getAllFrames({ tabId }).catch(() => null) : null,
      ]);
      const scope = await pageScopes(sites, settings);
      const frame = { tabId, frameId, documentId };
      // The user's scriptlets, those a filter update changed, and `host>>` filters of the page around a frame.
      const place = scriptletFrame({ frameId, parentFrameId, url }, frames ?? [], scope.scriptlets);
      if (place) void injectScriptletCalls(frame, place, engine?.enabled ?? [], settings.clipboardGuard);
      if (!hostname) return;
      // The user picked these in the top frame of this host; they apply there only.
      if (frameId === 0) void injectUserHiding(frame, hostname);
      const rejectRules = await rejectRulesFor(scope.autoReject, tabId, frameId, hostname, url);
      if (rejectRules) void injectAutoReject(frame, rejectRules);
      const cosmetics = inScope(hostname, scope.cosmetics);
      const scriptlets = inScope(hostname, scope.scriptlets);
      // The user's own filters apply with the same scopes as the lists.
      if (cosmetics) void injectUserCosmetics(frame, hostname);
      if (!engine?.enabled.length) return;
      // Reject first, then hide: a hidden banner cannot be answered, so the
      // cookie-notice lists wait until auto-reject has settled (see above).
      const hiding = rejectRules
        ? engine.enabled.filter((id) => !CONSENT_RULESETS.includes(id))
        : hidingLists(engine.enabled, scope, await siteOfFrame(tabId, frameId, hostname));
      await Promise.all([
        scriptlets ? injectEntityScriptlets(frame, hostname, engine.enabled, settings.clipboardGuard) : null,
        cosmetics ? injectSpecific(frame, hostname, hiding) : null,
        cosmetics ? injectProcedural(frame, hostname, hiding) : null,
      ]);
    })();
  });

  // ── Lazy generic element hiding (classes and ids reported by `generic.js`) ─
  browser.runtime.onMessage.addListener((msg: unknown, sender) => {
    if (!isGenericMessage(msg)) return;
    const tabId = sender.tab?.id;
    const hostname = webHostname(sender.url);
    if (tabId === undefined || !hostname) return;
    const frameId = sender.frameId ?? 0;
    void (async () => {
      const [engine, sites, settings] = await Promise.all([
        kv.get<EngineStatus | null>(ENGINE_KEY, null),
        getSites(),
        getSettings(),
      ]);
      const scope = await pageScopes(sites, settings);
      if (!inScope(hostname, scope.cosmetics)) return;
      // Reject first, then hide: until auto-reject has settled in the frame,
      // the cookie-notice lists wait (the content script then reports again).
      const held =
        !msg.settled && !msg.consentOnly && (await rejectRulesFor(scope.autoReject, tabId, frameId, hostname, sender.url!));
      const lists = hidingLists(engine?.enabled ?? [], scope, await siteOfFrame(tabId, frameId, hostname)).filter((id) =>
        msg.consentOnly ? CONSENT_RULESETS.includes(id) : !held || !CONSENT_RULESETS.includes(id),
      );
      const keys = msg.keys.filter((k): k is string => typeof k === 'string');
      const frame = { tabId, frameId, documentId: sender.documentId };
      // The user's generic hiding is never held back (it is not a cookie-notice list).
      await injectLazyGeneric(frame, hostname, lists, keys, msg.any === true, !msg.consentOnly);
    })();
  });

  // ── Per-page counters & lifetime stats ────────────────────────────────────
  // On each top-level navigation: fold the previous page's blocked count into
  // lifetime stats, then start a new per-page window for the popup counter.
  // Firefox only: on Chromium both come from the request log (`request-log.ts`).
  if (USES_WEBREQUEST) {
    // A page's first requests can come before the tab reports the new page, so its
    // window starts with the request for the page itself.
    const requested = new Map<number, number>();
    // Lifetime counters are kept on disk: pages of private windows never count.
    const privateTabs = new Set<number>();
    const notePrivate = (tab: Browser.tabs.Tab) => {
      if (tab.incognito && tab.id !== undefined) privateTabs.add(tab.id);
    };
    const knownTabs = browser.tabs.query({}).then((tabs) => tabs.forEach(notePrivate));
    browser.tabs.onCreated.addListener(notePrivate);
    browser.webRequest.onBeforeRequest.addListener(
      (d) => {
        if (d.tabId >= 0) requested.set(d.tabId, d.timeStamp);
        return undefined;
      },
      { urls: ['<all_urls>'], types: ['main_frame'] },
    );
    const countLeft = async (tabId: number, until?: number) => {
      await knownTabs;
      if (privateTabs.has(tabId)) return;
      const key = navKey(tabId);
      const since = (await browser.storage.session.get(key))[key] as number | undefined;
      if (since === undefined) return;
      const counts = await countMatched(tabId, since, until);
      if (counts.total === 0) return;
      const stats = await getStats();
      await kv.set(KEYS.stats, {
        ...stats,
        lifetimeBlocked: stats.lifetimeBlocked + counts.total,
        lifetimeAds: stats.lifetimeAds + counts.ads,
        lifetimeTrackers: stats.lifetimeTrackers + counts.trackers,
      });
    };
    browser.tabs.onUpdated.addListener((tabId, info, tab) => {
      notePrivate(tab);
      if (info.status !== 'loading' || !info.url) return;
      // Pages without a request of their own (from the back-forward cache) start now.
      const start = requested.get(tabId) ?? Date.now();
      requested.delete(tabId);
      enqueue('stats', async () => {
        await countLeft(tabId, start);
        await browser.storage.session.set({ [navKey(tabId)]: start });
      });
    });
    browser.tabs.onRemoved.addListener((tabId) => {
      requested.delete(tabId);
      enqueue('stats', async () => {
        await countLeft(tabId);
        privateTabs.delete(tabId);
        await browser.storage.session.remove(navKey(tabId));
      });
    });
  }

  // Firefox: the popup's counters come from the webRequest engine, which lives here.
  if (USES_WEBREQUEST) {
    browser.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
      if (!isPageCountsMessage(msg)) return;
      if (sender.id !== browser.runtime.id || !sender.url?.startsWith(browser.runtime.getURL('/'))) return;
      void countPage(msg.tabId).then(sendResponse, () => sendResponse(null));
      return true;
    });
    // Firefox's DevTools panel has no tabs, storage.session or scripting: it reads the log here.
    startLogRelay();
  }
});
