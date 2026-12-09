import { kv } from '../platform/ext';
import { KEYS } from '../storage/settings';
import { CATALOG } from './catalog';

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
  const o = await getListOverrides();
  const def = CATALOG.find((l) => l.id === id)?.defaultEnabled ?? false;
  if (enabled === def) delete o[id];
  else o[id] = enabled;
  await kv.set(KEYS.lists, o);
}
