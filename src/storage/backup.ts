/**
 * Backups and sync, runtime side shared by the dashboard and the background:
 * reads this profile's snapshot and applies one (from a backup file or from
 * sync) in a single `storage.local` write. See `backup-core.ts`.
 */
import { browser } from 'wxt/browser';
import { isExtension, kv } from '../platform/ext';
import { getStoredListOverrides } from '../lists/state';
import { getStoredUserFilters, readSource } from '../engine/user-filters-data';
import { MINE, USER_FILTERS_KEY, userDataKey, type CompiledFilters, type StoredSource } from '../engine/user-filters-core';
import { getStoredSettings, getStoredSites, KEYS } from './settings';
import { validateSnapshot, type Snapshot } from './backup-core';

/**
 * This profile's choices, normalised the same way as incoming snapshots. The
 * user's own, as stored: an organisation's policy never leaves the device in
 * a backup or through sync, and a restored or synced snapshot only replaces
 * the user's choices, which a policy still overrides where it sets something.
 */
export async function readSnapshot(): Promise<Snapshot> {
  const [settings, sites, lists, userFilters] = await Promise.all([
    getStoredSettings(),
    getStoredSites(),
    getStoredListOverrides(),
    getStoredUserFilters(),
  ]);
  return validateSnapshot({ settings, sites, lists, userFilters });
}

/**
 * Replaces this profile's choices with a validated snapshot. Compiled data of
 * sources that changed is dropped, so they compile again (My filters can be
 * handed over already compiled, as the dashboard does); data of removed
 * subscriptions is deleted.
 */
export async function applySnapshot(snapshot: Snapshot, compiledMine?: CompiledFilters): Promise<void> {
  const before = await getStoredUserFilters();
  const items: Record<string, unknown> = {
    [KEYS.settings]: snapshot.settings,
    [KEYS.sites]: snapshot.sites,
    [KEYS.lists]: snapshot.lists,
    [USER_FILTERS_KEY]: snapshot.userFilters,
  };
  const remove: string[] = [];
  if (compiledMine) items[userDataKey(MINE)] = { data: compiledMine } satisfies StoredSource;
  else if (snapshot.userFilters.text !== before.text) remove.push(userDataKey(MINE));
  const keep = new Map(snapshot.userFilters.subscriptions.map((s) => [s.id, s.url]));
  for (const sub of before.subscriptions) {
    // Same id with another address: the stored data belongs to the old list.
    if (keep.get(sub.id) !== sub.url) remove.push(userDataKey(sub.id));
  }
  if (!isExtension) {
    for (const [k, v] of Object.entries(items)) await kv.set(k, v);
    return;
  }
  if (remove.length) await browser.storage.local.remove(remove);
  // One write: the background syncs the engine once, with everything in place.
  await browser.storage.local.set(items);
}

/** Whether My filters in a snapshot need compiling before they apply. */
export async function mineNeedsCompile(snapshot: Snapshot): Promise<boolean> {
  if (!snapshot.userFilters.text.trim()) return false;
  const [before, stored] = await Promise.all([getStoredUserFilters(), readSource(MINE)]);
  return snapshot.userFilters.text !== before.text || !stored.data;
}
