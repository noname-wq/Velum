/**
 * Level exceptions, page side (popup, dashboard): what the protection level
 * blocked on a page, and adding or removing exceptions. The background turns
 * the stored exceptions into rules (`syncLevels`).
 */
import { browser } from 'wxt/browser';
import { isExtension } from '../platform/ext';
import { getStoredSettings, getStoredSites, updateSettings, updateSite } from '../storage/settings';
import { levelBlocks, type LevelBlock } from './levels-core';
import { logKey, type TabLog } from './request-log-core';

/** Hosts the level blocked on the current page of a tab (from its request log). */
export async function pageLevelBlocks(tabId: number | null): Promise<LevelBlock[]> {
  if (!isExtension) return [{ host: 'player.video.example', level: 'strict', count: 2 }];
  if (tabId === null) return [];
  const key = logKey(tabId);
  const stored: Record<string, unknown> = await browser.storage.session.get(key).catch(() => ({}));
  const log = (stored[key] as TabLog | undefined) ?? null;
  return log ? levelBlocks(log.entries) : [];
}

const add = (list: string[] | undefined, host: string) => [...new Set([...(list ?? []), host])].sort();
const remove = (list: string[] | undefined, host: string) => (list ?? []).filter((h) => h !== host);

/** Lifts level blocks of `host` on `site`, or everywhere when `site` is null. */
export async function allowAtLevel(site: string | null, host: string): Promise<void> {
  if (site === null) await updateSettings({ levelAllow: add((await getStoredSettings()).levelAllow, host) });
  else await updateSite(site, { levelAllow: add((await getStoredSites())[site]?.levelAllow, host) });
}

/** Removes a level exception (the user's own; a policy's stays). */
export async function removeLevelAllow(site: string | null, host: string): Promise<void> {
  if (site === null) await updateSettings({ levelAllow: remove((await getStoredSettings()).levelAllow, host) });
  else await updateSite(site, { levelAllow: remove((await getStoredSites())[site]?.levelAllow, host) });
}
