import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { countMatched, enableBadgeCount, syncPausedSites } from '@/src/engine/dnr';
import { ENGINE_KEY, syncRulesets, type EngineStatus } from '@/src/engine/rulesets';
import { injectProcedural, injectSpecific, matchesAny, syncGenericCosmetics } from '@/src/engine/cosmetic';
import { injectEntityScriptlets, syncScriptlets } from '@/src/engine/scriptlets';
import { startRequestLog } from '@/src/engine/request-log';
import { DEFAULT_STATS, getSettings, getSites, getStats, KEYS, pausedHosts } from '@/src/storage/settings';
import { kv } from '@/src/platform/ext';

const navKey = (tabId: number) => `nav:${tabId}`;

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
      enableBadgeCount(settings.showBadgeCount),
      browser.action.setBadgeBackgroundColor({ color: '#5b45d6' }),
    ]);
    scheduleContentScripts();
  }

  // Content-script registration (generic CSS, scriptlets) takes seconds when
  // many patterns change, and the browser processes it serially. It runs in
  // its own queue, coalesced to the latest state, so ruleset changes and
  // per-site pausing in DNR are never held up behind it.
  let scriptsQueue: Promise<void> = Promise.resolve();
  let scriptsPending = false;
  function scheduleContentScripts() {
    if (scriptsPending) return;
    scriptsPending = true;
    scriptsQueue = scriptsQueue
      .then(async () => {
        scriptsPending = false;
        const [engine, sites] = await Promise.all([kv.get<EngineStatus | null>(ENGINE_KEY, null), getSites()]);
        const enabled = engine?.enabled ?? [];
        const paused = pausedHosts(sites);
        await Promise.all([syncGenericCosmetics(enabled, paused), syncScriptlets(enabled, paused)]);
      })
      .catch((err) => console.error('[velum] content scripts', err));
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
    if (KEYS.sites in changes || KEYS.lists in changes) enqueue('sync', syncEngine);
    if (KEYS.settings in changes) {
      void getSettings().then((s) => enableBadgeCount(s.showBadgeCount));
    }
  });

  // ── Request log (per-tab timeline, session storage only) ──────────────────
  startRequestLog();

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
      const [engine, sites] = await Promise.all([
        kv.get<EngineStatus | null>(ENGINE_KEY, null),
        getSites(),
      ]);
      if (!engine?.enabled.length) return;
      if (matchesAny(hostname, new Set(pausedHosts(sites)))) return;
      const frame = { tabId, frameId, documentId };
      await Promise.all([
        injectEntityScriptlets(frame, hostname, engine.enabled),
        injectSpecific(frame, hostname, engine.enabled),
        injectProcedural(frame, hostname, engine.enabled),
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
