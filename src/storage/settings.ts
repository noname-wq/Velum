import { kv } from '../platform/ext';
import { t, type LanguagePref } from '../i18n';
import { getPolicy } from './managed';
import { effectiveSettings, effectiveSites } from './managed-core';
import { getPauses, getStoredPauses, newPause, savePauses, withPauses, type PauseKind } from './pauses';

export type Profile = 'relaxed' | 'balanced' | 'strict' | 'lockdown';
export type Theme = 'system' | 'light' | 'dark';
export type { LanguagePref };

/** Protection levels; `label` and `hint` are read in the interface language. */
export const PROFILES: readonly { readonly id: Profile; readonly label: string; readonly hint: string }[] = (
  ['relaxed', 'balanced', 'strict', 'lockdown'] as const
).map((id) => ({
  id,
  get label() {
    return t(`profile_${id}`);
  },
  get hint() {
    return t(`profile_${id}_hint`);
  },
}));

const RANK: Record<Profile, number> = { relaxed: 0, balanced: 1, strict: 2, lockdown: 3 };

/** Whether `profile` is at least as strict as `level`. */
export const atLeast = (profile: Profile, level: Profile) => RANK[profile] >= RANK[level];

/**
 * Where something applies: on every site except `hosts` (`all`), or only on
 * `hosts`. Hosts cover their subdomains.
 */
export interface HostScope {
  all: boolean;
  hosts: string[];
}

/**
 * Sites whose protection level satisfies `test`: the default level decides
 * for every site, and sites with their own level are the exceptions.
 */
export function profileScope(
  sites: Record<string, SiteSettings>,
  defaultProfile: Profile,
  test: (p: Profile) => boolean,
): HostScope {
  const all = test(defaultProfile);
  const hosts = Object.entries(sites)
    .filter(([, s]) => s.profile !== undefined && test(s.profile) !== all)
    .map(([host]) => host)
    .sort();
  return { all, hosts };
}

/** Removes `hosts` from a scope. */
export function withoutHosts(scope: HostScope, hosts: Iterable<string>): HostScope {
  const drop = new Set(hosts);
  return scope.all
    ? { all: true, hosts: [...new Set([...scope.hosts, ...drop])].sort() }
    : { all: false, hosts: scope.hosts.filter((h) => !drop.has(h)) };
}

export interface GlobalSettings {
  theme: Theme;
  /** Interface language: the browser's (`auto`) or one Velum is translated into. */
  language: LanguagePref;
  defaultProfile: Profile;
  showBadgeCount: boolean;
  /** Answer cookie banners with “reject all” through consent-platform rules. */
  autoReject: boolean;
  /** Strip tracking parameters (`utm_*`, `fbclid`, …) from pages and frames. */
  cleanLinks: boolean;
  /** Skip tracking redirectors (`google.com/url`, `l.facebook.com/l.php`, …) and AMP caches. */
  unwrapLinks: boolean;
  /** Send Global Privacy Control (`Sec-GPC: 1`, `navigator.globalPrivacyControl`). */
  gpc: boolean;
  /**
   * Firefox: check requests once more under the canonical name (CNAME) of
   * their host, so trackers behind a first-party name are blocked too.
   */
  uncloakCname: boolean;
  /** Turn hyperlink auditing (`<a ping>` requests) off in the browser. */
  blockPings: boolean;
  /** Limit WebRTC to the proxied interface, so it cannot reveal the address behind a proxy. */
  webrtcProxyOnly: boolean;
  /** Download signed filter updates between releases (`src/engine/updates.ts`). */
  filterUpdates: boolean;
  /** Suggest “Fix this site” in the popup when a page looks broken (`src/engine/breakage.ts`). */
  breakageHint: boolean;
  /** Keep the weekly privacy report on this device (`src/engine/insights.ts`); off removes it. */
  privacyReport: boolean;
  /** Site tweaks that are on (filter and script tweaks; list tweaks follow their list). See `src/lists/tweaks.ts`. */
  tweaks: string[];
  /**
   * Request hosts the Strict and Lockdown levels never block on any site
   * (frames, fonts and scripts; subdomains included). Lists still apply.
   */
  levelAllow: string[];
}

export interface SiteSettings {
  /** false = protection paused on this site */
  enabled: boolean;
  profile?: Profile;
  /** Request hosts allowed on this site (exceptions made with “Fix this site”). */
  allow?: string[];
  /**
   * Request hosts the Strict and Lockdown levels do not block on this site and
   * its subdomains (frames, fonts and scripts). Lists still apply.
   */
  levelAllow?: string[];
  /** false = element hiding is off on this site. */
  cosmetics?: false;
  /** false = scriptlets are off on this site. */
  scriptlets?: false;
  /** false = cookie banners are not rejected automatically on this site. */
  autoReject?: false;
  /** Selectors of elements the user hid on this site with the element zapper. */
  hide?: string[];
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
  language: 'auto',
  defaultProfile: 'balanced',
  showBadgeCount: true,
  autoReject: true,
  cleanLinks: true,
  unwrapLinks: true,
  gpc: true,
  uncloakCname: true,
  blockPings: true,
  webrtcProxyOnly: false,
  filterUpdates: true,
  breakageHint: true,
  privacyReport: true,
  tweaks: [],
  levelAllow: [],
};

export const DEFAULT_STATS: Stats = {
  lifetimeBlocked: 0,
  lifetimeAds: 0,
  lifetimeTrackers: 0,
  since: Date.now(),
};

/**
 * Settings in effect: the user's, with the organisation's policy laid over
 * them (`managed-core.ts`). Everything that applies or shows settings reads these.
 */
export async function getSettings(): Promise<GlobalSettings> {
  const [stored, policy] = await Promise.all([getStoredSettings(), getPolicy()]);
  return effectiveSettings(stored, policy);
}

/** The user's own settings as stored, without the policy: for writes, backups and sync. */
export async function getStoredSettings(): Promise<GlobalSettings> {
  return { ...DEFAULT_SETTINGS, ...(await kv.get<Partial<GlobalSettings>>(KEYS.settings, {})) };
}

/** Changes the user's own settings; returns the settings in effect afterwards. */
export async function updateSettings(patch: Partial<GlobalSettings>): Promise<GlobalSettings> {
  const next = { ...(await getStoredSettings()), ...patch };
  await kv.set(KEYS.settings, next);
  return effectiveSettings(next, await getPolicy());
}

/** Per-site settings in effect (the user's, with temporary pauses, then the policy's sites and pause rule laid over them). */
export async function getSites(): Promise<Record<string, SiteSettings>> {
  const [stored, pauses, policy] = await Promise.all([getStoredSites(), getPauses(), getPolicy()]);
  return effectiveSites(withPauses(stored, pauses), policy);
}

/** The user's own per-site settings as stored: for writes, backups and sync. */
export async function getStoredSites(): Promise<Record<string, SiteSettings>> {
  return kv.get<Record<string, SiteSettings>>(KEYS.sites, {});
}

export async function getSite(hostname: string): Promise<SiteSettings> {
  return (await getSites())[hostname] ?? { enabled: true };
}

/** Changes the user's own settings of a site. Pausing or resuming it also ends a temporary pause. */
export async function updateSite(hostname: string, patch: Partial<SiteSettings>): Promise<void> {
  await writeSite(hostname, patch);
  if (patch.enabled === undefined) return;
  const { [hostname]: ended, ...pauses } = await getStoredPauses();
  if (ended) await savePauses(pauses);
}

/** Pauses a site for a while or until `tabId` closes, in place of any other pause. */
export async function pauseSite(hostname: string, kind: PauseKind, tabId: number): Promise<void> {
  // The new pause first, so protection does not come back in between.
  await savePauses({ ...(await getPauses()), [hostname]: newPause(kind, tabId) });
  if ((await getStoredSites())[hostname]?.enabled === false) await writeSite(hostname, { enabled: true });
}

async function writeSite(hostname: string, patch: Partial<SiteSettings>): Promise<void> {
  const sites = await getStoredSites();
  const next: SiteSettings = { enabled: true, ...sites[hostname], ...patch };
  // Keep storage lean: drop empty and default-valued fields, then default entries.
  if (!next.allow?.length) delete next.allow;
  if (!next.levelAllow?.length) delete next.levelAllow;
  if (!next.hide?.length) delete next.hide;
  if (next.cosmetics !== false) delete next.cosmetics;
  if (next.scriptlets !== false) delete next.scriptlets;
  if (next.autoReject !== false) delete next.autoReject;
  if (next.profile === undefined) delete next.profile;
  if (isDefaultSite(next)) delete sites[hostname];
  else sites[hostname] = next;
  await kv.set(KEYS.sites, sites);
}

export async function getStats(): Promise<Stats> {
  return { ...DEFAULT_STATS, ...(await kv.get<Partial<Stats>>(KEYS.stats, {})) };
}

/** A site entry that changes nothing. */
export function isDefaultSite(s: SiteSettings): boolean {
  return s.enabled && s.profile === undefined && !hasExceptions(s) && !hasUserHiding(s);
}

/** Whether the user hid elements on a site with the element zapper. */
export const hasUserHiding = (s: SiteSettings) => !!s.hide?.length;

/**
 * The user's own hiding rules for a page on `hostname` (exact host, as picked).
 * They apply at every protection level, since the user asked for them, but
 * not while Velum is paused on the site.
 */
export function userHidingFor(sites: Record<string, SiteSettings>, hostname: string): string[] {
  const site = sites[hostname];
  return site?.enabled ? (site.hide ?? []) : [];
}

/** Whether a site has exceptions made with “Fix this site” or switched off by the user. */
export function hasExceptions(s: SiteSettings): boolean {
  return !!s.allow?.length || !!s.levelAllow?.length || s.cosmetics === false || s.scriptlets === false || s.autoReject === false;
}

/** Hostnames where element hiding must not run: paused sites and sites with it turned off. */
export function noCosmeticHosts(sites: Record<string, SiteSettings>): string[] {
  return Object.entries(sites)
    .filter(([, s]) => !s.enabled || s.cosmetics === false)
    .map(([host]) => host)
    .sort();
}

/** Hostnames where scriptlets must not run: paused sites and sites with them turned off. */
export function noScriptletHosts(sites: Record<string, SiteSettings>): string[] {
  return Object.entries(sites)
    .filter(([, s]) => !s.enabled || s.scriptlets === false)
    .map(([host]) => host)
    .sort();
}

/** Hostnames where cookie banners must not be rejected: paused sites and sites with it turned off. */
export function noAutoRejectHosts(sites: Record<string, SiteSettings>): string[] {
  return Object.entries(sites)
    .filter(([, s]) => !s.enabled || s.autoReject === false)
    .map(([host]) => host)
    .sort();
}

/**
 * Where cookie banners are rejected automatically: nowhere when the setting is
 * off; otherwise sites above the Relaxed level (which never changes pages),
 * minus paused sites, sites with it turned off and `excluded` hosts.
 */
export function autoRejectScope(
  sites: Record<string, SiteSettings>,
  settings: Pick<GlobalSettings, 'autoReject' | 'defaultProfile'>,
  excluded: Iterable<string> = [],
): HostScope {
  if (!settings.autoReject) return { all: false, hosts: [] };
  const changesPages = profileScope(sites, settings.defaultProfile, (p) => p !== 'relaxed');
  return withoutHosts(changesPages, [...noAutoRejectHosts(sites), ...excluded]);
}

/** Hostnames where protection is paused, for the DNR allow rule. */
/** Hosts whose level blocks are lifted, everywhere and per site (`levels-core.ts`). */
export function levelExceptions(sites: Record<string, SiteSettings>, settings: GlobalSettings) {
  return {
    everywhere: settings.levelAllow,
    sites: Object.fromEntries(Object.entries(sites).flatMap(([host, s]) => (s.levelAllow?.length ? [[host, s.levelAllow]] : []))),
  };
}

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
