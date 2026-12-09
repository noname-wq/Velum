import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { countMatched, enableBadgeCount, syncPausedSites } from '@/src/engine/dnr';
import {
  getSettings,
  getSites,
  getStats,
  KEYS,
  pausedHosts,
  type SiteSettings,
} from '@/src/storage/settings';
import { kv } from '@/src/platform/ext';

const navKey = (tabId: number) => `nav:${tabId}`;

export default defineBackground(() => {
  // Serialise read-modify-write on stats so concurrent tabs don't clobber each other.
  let statsQueue: Promise<void> = Promise.resolve();
  const enqueue = (job: () => Promise<void>) => {
    statsQueue = statsQueue.then(job).catch((err) => console.error('[velum] stats', err));
  };

  async function syncAll() {
    const [settings, sites] = await Promise.all([getSettings(), getSites()]);
    await Promise.all([
      syncPausedSites(pausedHosts(sites)),
      enableBadgeCount(settings.showBadgeCount),
      browser.action.setBadgeBackgroundColor({ color: '#5b45d6' }),
    ]);
  }

  browser.runtime.onInstalled.addListener(({ reason }) => {
    void syncAll();
    if (reason === 'install') {
      void browser.tabs.create({ url: browser.runtime.getURL('/dashboard.html#/welcome') });
    }
  });
  browser.runtime.onStartup.addListener(() => void syncAll());

  kv.watch((changes) => {
    if (KEYS.sites in changes) {
      const sites = (changes[KEYS.sites] ?? {}) as Record<string, SiteSettings>;
      void syncPausedSites(pausedHosts(sites));
    }
    if (KEYS.settings in changes) {
      void getSettings().then((s) => enableBadgeCount(s.showBadgeCount));
    }
  });

  // On each top-level navigation: fold the previous page's blocked count into
  // lifetime stats, then start a new per-page window for the popup counter.
  browser.tabs.onUpdated.addListener((tabId, info) => {
    if (info.status !== 'loading' || !info.url) return;
    enqueue(async () => {
      const key = navKey(tabId);
      const prev = (await browser.storage.session.get(key))[key] as number | undefined;
      const now = Date.now();
      await browser.storage.session.set({ [key]: now });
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
