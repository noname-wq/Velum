/**
 * Managed configuration for organisations, pure side: the policy an
 * administrator sets through the browser (`storage.managed`: Chromium's
 * `3rdparty.extensions` policies, checked against `managed-schema.json`;
 * Firefox's `policies.json`, `3rdparty.Extensions["velum@velum.dev"]`), its
 * validator and how it is laid over the user's own choices.
 *
 * - Whatever a policy sets is enforced and locked: the interface shows the
 *   control disabled, “Set by your organisation”. Lists and sites are locked
 *   one by one (per list, per site and field); the rest stays the user's.
 * - Policies are merged at read time (`effective*`), never written into the
 *   user's storage, so removing a policy brings the user's choices back, and
 *   backups and sync carry the user's choices only.
 * - Managed data comes from outside Velum: every entry is checked, and an
 *   entry that is not valid as a whole is ignored (and listed in `problems`).
 */
import { CATALOG } from '../lists/catalog';
import { MAX_SUBSCRIPTIONS, subscriptionUrl } from '../engine/subscription-url';
import type { Subscription, UserFilterSettings } from '../engine/user-filters-core';
import { coveredBy, isHostname } from './hostname';
import { MAX_LEVEL_ALLOW } from '../engine/levels-core';
import type { GlobalSettings, Profile, SiteSettings } from './settings';

/** Global settings a policy may set (look and language stay the user's). */
export const MANAGED_SETTINGS = [
  'defaultProfile',
  'autoReject',
  'cleanLinks',
  'unwrapLinks',
  'gpc',
  'uncloakCname',
  'blockPings',
  'webrtcProxyOnly',
  'clipboardGuard',
  'filterUpdates',
  'breakageHint',
  'privacyReport',
  'showBadgeCount',
] as const satisfies readonly (keyof GlobalSettings)[];
export type ManagedSetting = (typeof MANAGED_SETTINGS)[number];

/** Per-site fields a policy may set. */
export const MANAGED_SITE_FIELDS = ['enabled', 'profile', 'cosmetics', 'scriptlets', 'autoReject'] as const;
export type ManagedSiteField = (typeof MANAGED_SITE_FIELDS)[number];

export interface ManagedSite {
  /** false: protection paused on the site; true: it cannot be paused there. */
  enabled?: boolean;
  profile?: Profile;
  /** Element hiding, scriptlets, cookie auto-reject on the site: forced on (true) or off (false). */
  cosmetics?: boolean;
  scriptlets?: boolean;
  autoReject?: boolean;
  /** Request hosts the Strict and Lockdown levels do not block on the site, added to the user's. */
  levelAllow?: string[];
}

export interface Policy {
  settings: Partial<Pick<GlobalSettings, ManagedSetting>>;
  /** List switches, by catalogue id. */
  lists: Record<string, boolean>;
  /** Per-site settings, by hostname (exact host, as the user's site settings). */
  sites: Record<string, ManagedSite>;
  /** false: protection cannot be paused on any site, and the user's pauses are ignored. */
  allowPause: boolean;
  /** false: “My filters” and the user's own subscriptions are off and cannot be changed. */
  allowCustomFilters: boolean;
  /** false: sync through the browser account is off and cannot be turned on. */
  allowSync: boolean;
  /** Filter lists subscribed to for every user (addresses, normalised); compiled as untrusted. */
  subscriptions: string[];
  /** Request hosts the Strict and Lockdown levels never block, added to the user's own. */
  levelAllow: string[];
}

export const EMPTY_POLICY: Policy = {
  settings: {},
  lists: {},
  sites: {},
  allowPause: true,
  allowCustomFilters: true,
  allowSync: true,
  subscriptions: [],
  levelAllow: [],
};

export interface PolicyCheck {
  policy: Policy;
  /** Entries that were ignored, as paths into the policy (`settings.gpc`, `sites.example.com`). */
  problems: string[];
}

/** Most sites a policy may carry settings for. */
export const MAX_MANAGED_SITES = 5000;

const PROFILE_IDS: readonly string[] = ['relaxed', 'balanced', 'strict', 'lockdown'] satisfies Profile[];
const isProfile = (v: unknown): v is Profile => typeof v === 'string' && PROFILE_IDS.includes(v);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const LIST_IDS = new Set(CATALOG.map((l) => l.id));
const TOP_KEYS = ['settings', 'lists', 'sites', 'allowPause', 'allowCustomFilters', 'allowSync', 'subscriptions', 'levelAllow'];
const isHostList = (v: unknown): v is string[] => Array.isArray(v) && v.length <= MAX_LEVEL_ALLOW && v.every(isHostname);
const union = (a: readonly string[] | undefined, b: readonly string[] | undefined) => [...new Set([...(a ?? []), ...(b ?? [])])].sort();
/** Paths shown in problems are cut to this length (hostnames and ids come from the policy). */
const shown = (s: string) => (s.length > 80 ? `${s.slice(0, 79)}…` : s);

function validateSite(raw: unknown): ManagedSite | null {
  if (!isRecord(raw)) return null;
  const site: ManagedSite = {};
  for (const [key, v] of Object.entries(raw)) {
    if (key === 'profile') {
      if (!isProfile(v)) return null;
      site.profile = v;
    } else if (key === 'levelAllow') {
      if (!isHostList(v)) return null;
      if (v.length) site.levelAllow = [...new Set(v)].sort();
    } else if ((MANAGED_SITE_FIELDS as readonly string[]).includes(key)) {
      if (typeof v !== 'boolean') return null;
      site[key as Exclude<ManagedSiteField, 'profile'>] = v;
    } else {
      return null;
    }
  }
  return Object.keys(site).length ? site : null;
}

/**
 * Checks a policy as the browser hands it over (`storage.managed.get()`) and
 * returns a clean copy. Each setting, list, site and subscription is taken
 * whole or ignored; nothing here throws.
 */
export function validatePolicy(raw: unknown): PolicyCheck {
  const policy: Policy = { ...EMPTY_POLICY, settings: {}, lists: {}, sites: {}, subscriptions: [], levelAllow: [] };
  const problems: string[] = [];
  if (!isRecord(raw)) return { policy, problems: raw === undefined || raw === null ? [] : ['(policy)'] };

  for (const key of Object.keys(raw)) if (!TOP_KEYS.includes(key)) problems.push(shown(key));

  if (raw.settings !== undefined) {
    if (!isRecord(raw.settings)) problems.push('settings');
    else {
      for (const [key, v] of Object.entries(raw.settings)) {
        const ok =
          key === 'defaultProfile'
            ? isProfile(v)
            : (MANAGED_SETTINGS as readonly string[]).includes(key) && typeof v === 'boolean';
        if (ok) (policy.settings as Record<string, unknown>)[key] = v;
        else problems.push(`settings.${shown(key)}`);
      }
    }
  }

  if (raw.lists !== undefined) {
    if (!isRecord(raw.lists)) problems.push('lists');
    else {
      for (const [id, v] of Object.entries(raw.lists)) {
        if (LIST_IDS.has(id) && typeof v === 'boolean') policy.lists[id] = v;
        else problems.push(`lists.${shown(id)}`);
      }
    }
  }

  if (raw.sites !== undefined) {
    if (!isRecord(raw.sites)) problems.push('sites');
    else {
      const entries = Object.entries(raw.sites);
      if (entries.length > MAX_MANAGED_SITES) problems.push('sites');
      else {
        for (const [host, v] of entries) {
          const site = isHostname(host) ? validateSite(v) : null;
          if (site) policy.sites[host] = site;
          else problems.push(`sites.${shown(host)}`);
        }
      }
    }
  }

  for (const key of ['allowPause', 'allowCustomFilters', 'allowSync'] as const) {
    if (raw[key] === undefined) continue;
    if (typeof raw[key] === 'boolean') policy[key] = raw[key];
    else problems.push(key);
  }

  if (raw.subscriptions !== undefined) {
    if (!Array.isArray(raw.subscriptions) || raw.subscriptions.length > MAX_SUBSCRIPTIONS) problems.push('subscriptions');
    else {
      raw.subscriptions.forEach((v: unknown, i) => {
        const url = typeof v === 'string' ? subscriptionUrl(v) : null;
        if (url && url.href.length <= 2048) {
          if (!policy.subscriptions.includes(url.href)) policy.subscriptions.push(url.href);
        } else problems.push(`subscriptions[${i}]`);
      });
    }
  }

  if (raw.levelAllow !== undefined) {
    if (isHostList(raw.levelAllow)) policy.levelAllow = [...new Set(raw.levelAllow)].sort();
    else problems.push('levelAllow');
  }

  return { policy, problems };
}

/** Whether a policy sets anything at all. */
export function isManaged(p: Policy): boolean {
  return (
    Object.keys(p.settings).length > 0 ||
    Object.keys(p.lists).length > 0 ||
    Object.keys(p.sites).length > 0 ||
    p.subscriptions.length > 0 ||
    p.levelAllow.length > 0 ||
    !p.allowPause ||
    !p.allowCustomFilters ||
    !p.allowSync
  );
}

// ── Locks ───────────────────────────────────────────────────────────────────

export const settingLocked = (p: Policy, key: keyof GlobalSettings): boolean =>
  (p.settings as Partial<GlobalSettings>)[key] !== undefined;

export const listLocked = (p: Policy, id: string): boolean => p.lists[id] !== undefined;

/**
 * Whether a site's field is set by the policy, on the host or on a parent domain
 * (pausing is locked everywhere while `allowPause` is false).
 */
export function siteLocked(p: Policy, host: string, field: ManagedSiteField): boolean {
  if (field === 'enabled' && !p.allowPause) return true;
  return Object.entries(p.sites).some(([h, s]) => coveredBy(host, h) && s[field] !== undefined);
}

// ── Merge ───────────────────────────────────────────────────────────────────

export function effectiveSettings(stored: GlobalSettings, p: Policy): GlobalSettings {
  const out = { ...stored, ...p.settings };
  return p.levelAllow.length ? { ...out, levelAllow: union(stored.levelAllow, p.levelAllow) } : out;
}

/** Whether a level exception (everywhere when `host` is null, else on that site) comes from the policy. */
export const levelAllowLocked = (p: Policy, host: string | null, allowed: string): boolean =>
  (host === null ? p.levelAllow : (p.sites[host]?.levelAllow ?? [])).includes(allowed);

/** List overrides (`lists` in storage) with the managed switches laid over them. */
export function effectiveLists(stored: Record<string, boolean>, p: Policy): Record<string, boolean> {
  return { ...stored, ...p.lists };
}

const SWITCHES = ['cosmetics', 'scriptlets', 'autoReject'] as const;

export function effectiveSites(stored: Record<string, SiteSettings>, p: Policy): Record<string, SiteSettings> {
  const managed = Object.entries(p.sites);
  if (!managed.length && p.allowPause) return stored;
  const out: Record<string, SiteSettings> = {};
  for (const [host, s] of Object.entries(stored)) out[host] = !p.allowPause && !s.enabled ? { ...s, enabled: true } : s;
  for (const [host, m] of managed) {
    const site: SiteSettings = { enabled: true, ...out[host] };
    if (m.enabled !== undefined) site.enabled = m.enabled;
    if (m.profile !== undefined) site.profile = m.profile;
    for (const key of SWITCHES) {
      if (m[key] === false) site[key] = false;
      else if (m[key] === true) delete site[key];
    }
    if (m.levelAllow?.length) site.levelAllow = union(site.levelAllow, m.levelAllow);
    out[host] = site;
  }
  // What a policy sets for a site holds on its subdomains too: the user's own choices there give way.
  for (const [host, s] of Object.entries(out)) {
    const above = managed.filter(([h]) => h !== host && coveredBy(host, h)).map(([, m]) => m);
    if (!above.length) continue;
    const own = p.sites[host];
    const sets = (key: 'enabled' | 'profile' | (typeof SWITCHES)[number]) => own?.[key] === undefined && above.some((m) => m[key] !== undefined);
    const site: SiteSettings = { ...s };
    if (sets('enabled')) site.enabled = true;
    if (sets('profile')) delete site.profile;
    for (const key of SWITCHES) if (sets(key)) delete site[key];
    out[host] = site;
  }
  return out;
}

/** Stable source id of a managed subscription (`m` + FNV-1a of its address), within the subscription id format. */
export function managedSubscriptionId(url: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < url.length; i++) {
    h ^= url.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `m${h.toString(36)}`;
}

/**
 * The user's filters as they apply: managed subscriptions first (always on),
 * then the user's own; without `allowCustomFilters` only the managed ones,
 * and “My filters” off. A user subscription to a managed address is left out.
 */
export function effectiveUserFilters(stored: UserFilterSettings, p: Policy): UserFilterSettings {
  if (p.allowCustomFilters && !p.subscriptions.length) return stored;
  const managed: Subscription[] = p.subscriptions.map((url) => ({
    id: managedSubscriptionId(url),
    url,
    title: new URL(url).hostname,
    enabled: true,
    addedAt: 0,
    managed: true,
  }));
  const urls = new Set(p.subscriptions);
  const own = p.allowCustomFilters ? stored.subscriptions.filter((s) => !urls.has(s.url)) : [];
  return { ...stored, enabled: p.allowCustomFilters && stored.enabled, subscriptions: [...managed, ...own] };
}
