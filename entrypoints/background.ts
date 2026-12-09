import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { countMatched, enableBadgeCount, syncLevels, syncPausedSites, syncSiteExceptions } from '@/src/engine/dnr';
import { ENGINE_KEY, syncRulesets, type EngineStatus } from '@/src/engine/rulesets';
import { injectProcedural, injectSpecific, inScope, syncGenericCosmetics } from '@/src/engine/cosmetic';
import { injectEntityScriptlets, syncScriptlets } from '@/src/engine/scriptlets';
import { startRequestLog } from '@/src/engine/request-log';
import { startFixFlow, testExclusions } from '@/src/engine/fix';
import {
  atLeast,
  DEFAULT_STATS,
  getSettings,
  getSites,
  getStats,
  KEYS,
  noCosmeticHosts,
  noScriptletHosts,
  pausedHosts,
  profileScope,
  withoutHosts,
  type GlobalSettings,
  type SiteSettings,
} from '@/src/storage/settings';
import { kv } from '@/src/platform/ext';

const navKey = (tabId: number) => `nav:${tabId}`;

/**
 * Where element hiding and scriptlets run: sites above the Relaxed level,
 * minus paused sites, sites where the user turned them off, and sites in a
 * running “Fix this site” test.
 */
async function pageScopes(sites: Record<string, SiteSettings>, settings: GlobalSettings) {
  const test = await testExclusions();
  const changesPages = profileScope(sites, settings.defaultProfile, (p) => p !== 'relaxed');
  return {
    cosmetics: withoutHosts(changesPages, [...noCosmeticHosts(sites), ...test.cosmetics]),
    scriptlets: withoutHosts(changesPages, [...noScriptletHosts(sites), ...test.scriptlets]),
  };
}

/** Where the Strict and Lockdown levels add their blocks. */
const levelScopes = (sites: Record<string, SiteSettings>, settings: GlobalSettings) => ({
  strict: profileScope(sites, settings.defaultProfile, (p) => atLeast(p, 'strict')),
  lockdown: profileScope(sites, settings.defaultProfile, (p) => atLeast(p, 'lockdown')),
});

const siteAllowances = (sites: Record<string, SiteSettings>) =>
  Object.fromEntries(Object.entries(sites).flatMap(([host, s]) => (s.allow?.length ? [[host, s.allow]] : [])));

export default defineBackground(() => {
  // ── Serialised jobs ───────────────────────────────────────────────────────
  // Engine syncs and stats updates are read-modify-write; run them one at a time.
  let queue: Promise<void> = Promise.resolve();
  const enqueue = (label: string, job: () => Promise<void>) => {
    queue = queue.then(job).catch((err) => console.error(`[velum] ${label}`, err));
  };

  async function syncEngine() {
    const [settings, sites] = await Promise.all([getSettings(), getSites()]);
    await syncRulesets();
    await Promise.all([
      syncPausedSites(pausedHosts(sites)),
      syncSiteExceptions(siteAllowances(sites)),
      syncLevels(levelScopes(sites, settings)),
      enableBadgeCount(settings.showBadgeCount),
      browser.action.setBadgeBackgroundColor({ color: '#5b45d6' }),
    ]);
    scheduleContentScripts();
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
        const scope = await pageScopes(sites, settings);
        await Promise.all([syncGenericCosmetics(enabled, scope.cosmetics), syncScriptlets(enabled, scope.scriptlets)]);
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
  browser.runtime.onStartup.addListener(() => enqueue('sync', syncEngine));

  kv.watch((changes) => {
    // Settings hold the default protection level, which shapes rules and content scripts.
    if (KEYS.sites in changes || KEYS.lists in changes || KEYS.settings in changes) enqueue('sync', syncEngine);
  });

  // ── Request log (per-tab timeline, session storage only) ──────────────────
  startRequestLog();

  // ── Fix this site (bisection with temporary, tab-scoped exceptions) ───────
  startFixFlow(scheduleContentScripts);

  // ── Site-specific cosmetic filters and entity scriptlets ──────────────────
  browser.webNavigation.onCommitted.addListener(({ tabId, frameId, documentId, url }) => {
    let hostname: string;
    try {
      const u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
      hostname = u.hostname;
    } catch {
      return;
    }
    void (async () => {
      const [engine, sites, settings] = await Promise.all([
        kv.get<EngineStatus | null>(ENGINE_KEY, null),
        getSites(),
        getSettings(),
      ]);
      if (!engine?.enabled.length) return;
      const scope = await pageScopes(sites, settings);
      const cosmetics = inScope(hostname, scope.cosmetics);
      const scriptlets = inScope(hostname, scope.scriptlets);
      const frame = { tabId, frameId, documentId };
      await Promise.all([
        scriptlets ? injectEntityScriptlets(frame, hostname, engine.enabled) : null,
        cosmetics ? injectSpecific(frame, hostname, engine.enabled) : null,
        cosmetics ? injectProcedural(frame, hostname, engine.enabled) : null,
      ]);
    })();
  });

  // ── Per-page counters & lifetime stats ────────────────────────────────────
  // On each top-level navigation: fold the previous page's blocked count into
  // lifetime stats, then start a new per-page window for the popup counter.
  browser.tabs.onUpdated.addListener((tabId, info) => {
    if (info.status !== 'loading' || !info.url) return;
    enqueue('stats', async () => {
      const key = navKey(tabId);
      const prev = (await browser.storage.session.get(key))[key] as number | undefined;
      await browser.storage.session.set({ [key]: Date.now() });
      if (prev === undefined) return;
      const counts = await countMatched(tabId, prev);
      if (counts.total === 0) return;
      const stats = await getStats();
      await kv.set(KEYS.stats, {
        ...stats,
        lifetimeBlocked: stats.lifetimeBlocked + counts.total,
        lifetimeAds: stats.lifetimeAds + counts.ads,
        lifetimeTrackers: stats.lifetimeTrackers + counts.trackers,
      });
    });
  });

  browser.tabs.onRemoved.addListener((tabId) => {
    void browser.storage.session.remove(navKey(tabId));
  });
});
