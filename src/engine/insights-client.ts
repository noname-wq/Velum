/**
 * Privacy report, dashboard side: reads `insights` (read only) and asks the
 * background to clear it. Outside the extension it serves demo data for the
 * design preview and screenshots.
 */
import { browser } from 'wxt/browser';
import { isExtension, kv } from '../platform/ext';
import { addBlocks, INSIGHTS_KEY, isInsights, lastDays, newInsights, type BlockEvent, type Insights } from './insights-core';
import type { InsightsMessage } from './insights';

export async function getInsights(): Promise<Insights | null> {
  if (!isExtension) return demoInsights(Date.now());
  const stored = await kv.get<unknown>(INSIGHTS_KEY, null);
  return isInsights(stored) ? stored : null;
}

export async function clearInsights(): Promise<void> {
  if (!isExtension) return;
  const msg: InsightsMessage = { type: 'insights:clear' };
  await browser.runtime.sendMessage(msg);
}

/** A plausible fortnight for the preview: deterministic, so screenshots are stable. */
function demoInsights(now: number): Insights {
  const sites = ['news.example', 'shop.example', 'recipes.example', 'forum.example', 'video.example', 'blog.example', 'travel.example', 'docs.example', 'weather.example', 'sports.example', 'bank.example', 'mail.example'];
  const trackers: [string, number][] = [
    ['doubleclick.net', 11], ['google-analytics.com', 10], ['googletagmanager.com', 9], ['facebook.net', 7], ['criteo.com', 5],
    ['amazon-adsystem.com', 5], ['scorecardresearch.com', 4], ['adnxs.com', 4], ['taboola.com', 3], ['hotjar.com', 3],
    ['bing.com', 3], ['tiktok.com', 2], ['quantserve.com', 2], ['clarity.ms', 2], ['tracker.cdn-metrics.example', 1],
  ];
  const events: BlockEvent[] = [];
  const days = lastDays(now, 14);
  days.forEach((date, i) => {
    const t = new Date(`${date}T12:00:00`).getTime();
    const load = 3 + ((i * 7) % 6) + (i >= 7 ? 2 : 0);
    for (let v = 0; v < load; v++) {
      const s = (i * 5 + v * 7) % sites.length;
      // Each tracker is on its own share of the sites, more requests on busier pages.
      for (const [domain, reach] of trackers) {
        if ((s + domain.length) % 12 < reach) for (let r = 0; r <= (s + v) % 3; r++) events.push({ t, domain, site: sites[s]! });
      }
    }
  });
  return addBlocks(newInsights(new Date(`${days[0]}T00:00:00`).getTime() - 1, 'demo'), events, now);
}
