import { kv } from '../platform/ext';
import { getStoredSettings, KEYS, updateSettings } from '../storage/settings';
import { getPolicy } from '../storage/managed';
import { effectiveLists } from '../storage/managed-core';
import { CATALOG } from './catalog';
import { withTweak, type Tweak } from './tweaks';

/** User overrides on top of each list's `defaultEnabled`. */
type ListOverrides = Record<string, boolean>;

/** List switches in effect: the user's, with the organisation's policy laid over them. */
export async function getListOverrides(): Promise<ListOverrides> {
  const [stored, policy] = await Promise.all([getStoredListOverrides(), getPolicy()]);
  return effectiveLists(stored, policy);
}

/** The user's own list switches as stored: for writes, backups and sync. */
export async function getStoredListOverrides(): Promise<ListOverrides> {
  return kv.get<ListOverrides>(KEYS.lists, {});
}

export function isEnabled(id: string, overrides: ListOverrides): boolean {
  return overrides[id] ?? CATALOG.find((l) => l.id === id)?.defaultEnabled ?? false;
}

export async function getEnabledLists(): Promise<string[]> {
  const o = await getListOverrides();
  return CATALOG.filter((l) => isEnabled(l.id, o)).map((l) => l.id);
}

export async function setListEnabled(id: string, enabled: boolean): Promise<void> {
  await setListsEnabled({ [id]: enabled });
}

/** Switches several lists in one storage write (one engine sync). */
export async function setListsEnabled(patch: Record<string, boolean>): Promise<void> {
  const o = await getStoredListOverrides();
  for (const [id, enabled] of Object.entries(patch)) {
    const def = CATALOG.find((l) => l.id === id)?.defaultEnabled ?? false;
    if (enabled === def) delete o[id];
    else o[id] = enabled;
  }
  await kv.set(KEYS.lists, o);
}

/** Switches a tweak: a list tweak switches its list, the others are kept in `settings.tweaks`. */
export async function setTweak(tweak: Tweak, on: boolean): Promise<void> {
  if (tweak.list) return setListEnabled(tweak.list, on);
  const settings = await getStoredSettings();
  await updateSettings({ tweaks: withTweak(settings.tweaks, tweak.id, on) });
}
