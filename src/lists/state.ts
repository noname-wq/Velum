import { kv } from '../platform/ext';
import { getSettings, KEYS, updateSettings } from '../storage/settings';
import { CATALOG } from './catalog';
import { withTweak, type Tweak } from './tweaks';

/** User overrides on top of each list's `defaultEnabled`. */
type ListOverrides = Record<string, boolean>;

export async function getListOverrides(): Promise<ListOverrides> {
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
  const o = await getListOverrides();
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
  const settings = await getSettings();
  await updateSettings({ tweaks: withTweak(settings.tweaks, tweak.id, on) });
}
