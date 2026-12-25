/**
 * Temporary pauses: a site paused for a while, or until a tab closes.
 *
 * They are kept apart from the site's settings and laid over them at read time
 * (`getSites`), so they are never synced or backed up. They live in
 * `storage.session`: a pause nobody ended is over when the browser quits.
 */
import { browser } from 'wxt/browser';
import { isExtension, kv, PAUSES_KEY } from '../platform/ext';
import type { SiteSettings } from './settings';

export type PauseKind = '10min' | 'hour' | 'tab';

export interface Pause {
  kind: PauseKind;
  /** When it ends (ms epoch); not for `tab`. */
  until?: number;
  /** The tab whose closing ends it (`tab`). */
  tab?: number;
}

/** Host → its temporary pause. */
export type Pauses = Record<string, Pause>;

const LENGTH_MS = { '10min': 10 * 60_000, hour: 60 * 60_000 } as const;

export function newPause(kind: PauseKind, tab: number, now = Date.now()): Pause {
  return kind === 'tab' ? { kind, tab } : { kind, until: now + LENGTH_MS[kind] };
}

/** The pauses still in effect at `now`; with `tabs`, only those of tabs that are open. */
export function activePauses(pauses: Pauses, now: number, tabs?: ReadonlySet<number | undefined>): Pauses {
  return Object.fromEntries(
    Object.entries(pauses).filter(([, p]) => (p.until !== undefined ? p.until > now : p.tab !== undefined && (!tabs || tabs.has(p.tab)))),
  );
}

/** When the next timed pause ends, or null. */
export function nextEnd(pauses: Pauses): number | null {
  const ends = Object.values(pauses).flatMap((p) => p.until ?? []);
  return ends.length ? Math.min(...ends) : null;
}

/** Per-site settings with the temporary pauses laid over them. */
export function withPauses(sites: Record<string, SiteSettings>, pauses: Pauses): Record<string, SiteSettings> {
  const hosts = Object.keys(pauses);
  if (!hosts.length) return sites;
  return { ...sites, ...Object.fromEntries(hosts.map((host) => [host, { ...sites[host], enabled: false }])) };
}

export async function getStoredPauses(): Promise<Pauses> {
  if (!isExtension) return kv.get<Pauses>(PAUSES_KEY, {});
  return ((await browser.storage.session.get(PAUSES_KEY))[PAUSES_KEY] as Pauses | undefined) ?? {};
}

/** The temporary pauses in effect. */
export const getPauses = async (): Promise<Pauses> => activePauses(await getStoredPauses(), Date.now());

export async function savePauses(pauses: Pauses): Promise<void> {
  if (!isExtension) return kv.set(PAUSES_KEY, pauses);
  await browser.storage.session.set({ [PAUSES_KEY]: pauses });
}
