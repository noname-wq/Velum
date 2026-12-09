import { kv } from '../platform/ext';

export type Profile = 'relaxed' | 'balanced' | 'strict' | 'lockdown';
export type Theme = 'system' | 'light' | 'dark';

export const PROFILES: { id: Profile; label: string; hint: string }[] = [
  { id: 'relaxed', label: 'Relaxed', hint: 'Ads only. Maximum compatibility.' },
  { id: 'balanced', label: 'Balanced', hint: 'Ads, trackers and annoyances.' },
  { id: 'strict', label: 'Strict', hint: 'Also blocks third-party fonts and frames.' },
  { id: 'lockdown', label: 'Lockdown', hint: 'Also blocks scripts. Expect breakage.' },
];

export interface GlobalSettings {
  theme: Theme;
  defaultProfile: Profile;
  cookieBanners: boolean;
  annoyances: boolean;
  showBadgeCount: boolean;
}

export interface SiteSettings {
  /** false = protection paused on this site */
  enabled: boolean;
  profile?: Profile;
}

export interface Stats {
  lifetimeBlocked: number;
  lifetimeAds: number;
  lifetimeTrackers: number;
  since: number;
}

export const KEYS = {
  settings: 'settings',
  sites: 'sites',
  stats: 'stats',
  lists: 'lists',
} as const;

export const DEFAULT_SETTINGS: GlobalSettings = {
  theme: 'system',
  defaultProfile: 'balanced',
  cookieBanners: true,
  annoyances: true,
  showBadgeCount: true,
};

export const DEFAULT_STATS: Stats = {
  lifetimeBlocked: 0,
  lifetimeAds: 0,
  lifetimeTrackers: 0,
  since: Date.now(),
};

export async function getSettings(): Promise<GlobalSettings> {
  return { ...DEFAULT_SETTINGS, ...(await kv.get<Partial<GlobalSettings>>(KEYS.settings, {})) };
}

export async function updateSettings(patch: Partial<GlobalSettings>): Promise<GlobalSettings> {
  const next = { ...(await getSettings()), ...patch };
  await kv.set(KEYS.settings, next);
  return next;
}

export async function getSites(): Promise<Record<string, SiteSettings>> {
  return kv.get<Record<string, SiteSettings>>(KEYS.sites, {});
}

export async function getSite(hostname: string): Promise<SiteSettings> {
  return (await getSites())[hostname] ?? { enabled: true };
}

export async function updateSite(hostname: string, patch: Partial<SiteSettings>): Promise<void> {
  const sites = await getSites();
  const next: SiteSettings = { enabled: true, ...sites[hostname], ...patch };
  // Keep storage lean: drop entries that equal the defaults.
  if (next.enabled && next.profile === undefined) delete sites[hostname];
  else sites[hostname] = next;
  await kv.set(KEYS.sites, sites);
}

export async function getStats(): Promise<Stats> {
  return { ...DEFAULT_STATS, ...(await kv.get<Partial<Stats>>(KEYS.stats, {})) };
}

/** Hostnames where protection is paused, for the DNR allow rule. */
export function pausedHosts(sites: Record<string, SiteSettings>): string[] {
  return Object.entries(sites)
    .filter(([, s]) => !s.enabled)
    .map(([host]) => host)
    .sort();
}

export function applyTheme(theme: Theme): void {
  const dark =
    theme === 'dark' ||
    (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}
