/**
 * The user's own filters, read side: settings and compiled sources as the
 * engine modules see them (background and dashboard). See `user-filters-core.ts`.
 */
import { browser } from 'wxt/browser';
import { isExtension, kv } from '../platform/ext';
import { isText } from '../i18n';
import {
  DEFAULT_USER_FILTERS,
  REFRESH_AFTER_MS,
  type CompileJob,
  type CompileResult,
  EMPTY_VIEW,
  isUserDataKey,
  MINE,
  USER_FILTERS_KEY,
  USER_FORMAT,
  USER_SYNTAX,
  USER_RULES_KEY,
  userDataKey,
  userRulesetId,
  userView,
  type StoredSource,
  type UserFilterSettings,
  type UserSource,
  type UserView,
} from './user-filters-core';
import { TWEAKS_FILE, tweakSources, type CompiledTweaks } from './tweaks-core';
import { getSettings, KEYS, type GlobalSettings } from '../storage/settings';
import { getPolicy } from '../storage/managed';
import { effectiveUserFilters } from '../storage/managed-core';

let view: Promise<UserView> | null = null;
let origins: Promise<Record<number, [string, string]>> | null = null;
const listeners = new Set<() => void>();

if (isExtension) {
  browser.storage.onChanged.addListener((changes, area) => {
    // The organisation's policy may add subscriptions or turn the user's filters off.
    if (area === 'managed') {
      view = null;
      for (const fn of listeners) fn();
      return;
    }
    if (area !== 'local') return;
    const keys = Object.keys(changes);
    const tweaksChanged =
      KEYS.settings in changes &&
      JSON.stringify((changes[KEYS.settings]!.oldValue as Partial<GlobalSettings> | undefined)?.tweaks ?? []) !==
        JSON.stringify((changes[KEYS.settings]!.newValue as Partial<GlobalSettings> | undefined)?.tweaks ?? []);
    if (tweaksChanged || keys.some((k) => k === USER_FILTERS_KEY || isUserDataKey(k))) {
      view = null;
      for (const fn of listeners) fn();
    }
    if (USER_RULES_KEY in changes) origins = null;
  });
}

/**
 * The user's filters in effect: managed subscriptions first, then the user's
 * own (none, and “My filters” off, when the policy does not allow them).
 */
export async function getUserFilters(): Promise<UserFilterSettings> {
  const [stored, policy] = await Promise.all([getStoredUserFilters(), getPolicy()]);
  return effectiveUserFilters(stored, policy);
}

/** The user's own filters as stored: for writes, backups and sync. */
export async function getStoredUserFilters(): Promise<UserFilterSettings> {
  return { ...DEFAULT_USER_FILTERS, ...(await kv.get<Partial<UserFilterSettings>>(USER_FILTERS_KEY, {})) };
}

export const readSource = (sourceId: string) => kv.get<StoredSource>(userDataKey(sourceId), {});

/** Source ids of every source the user has, enabled or not, in order. */
export const sourceIds = (settings: UserFilterSettings) => [MINE, ...settings.subscriptions.map((s) => s.id)];

/** Enabled sources with data in the current format, My filters first. */
export async function enabledSources(settings?: UserFilterSettings): Promise<UserSource[]> {
  const s = settings ?? (await getUserFilters());
  const ids = [...(s.enabled ? [MINE] : []), ...s.subscriptions.filter((sub) => sub.enabled).map((sub) => sub.id)];
  const stored = await Promise.all(ids.map(readSource));
  return ids.flatMap((id, i) => {
    const data = stored[i]?.data;
    return data && data.format === USER_FORMAT ? [{ rulesetId: userRulesetId(id), data }] : [];
  });
}

let compiledTweaks: Promise<CompiledTweaks> | null = null;

/** The compiled filter tweaks bundled with this build (`public/tweaks/index.json`). */
function loadTweaks(): Promise<CompiledTweaks> {
  compiledTweaks ??= fetch(browser.runtime.getURL(TWEAKS_FILE as '/'))
    .then((r) => r.json() as Promise<CompiledTweaks>)
    .catch(() => ({}));
  return compiledTweaks;
}

/** Filter tweaks that are on, as sources (after the user's own). */
export async function enabledTweakSources(): Promise<UserSource[]> {
  const [settings, compiled] = await Promise.all([getSettings(), loadTweaks()]);
  return tweakSources(settings.tweaks, compiled);
}

/**
 * The enabled sources merged for lookups (cached until they change): the
 * user's filters, then the filter tweaks that are on, which inject, scope and
 * report like the user's filters. Tweaks have no network filters, so the
 * network budget (`enabledSources`) leaves them out.
 */
export function activeUserView(): Promise<UserView> {
  if (!isExtension) return Promise.resolve(EMPTY_VIEW);
  view ??= Promise.all([enabledSources(), enabledTweakSources()])
    .then(([user, tweaks]) => userView([...user, ...tweaks]))
    .catch(() => EMPTY_VIEW);
  return view;
}

/** Calls `fn` when the user's filters or the tweaks that are on change. */
export function onUserFiltersChange(fn: () => void): void {
  listeners.add(fn);
}

/** Where the user rules in effect come from: id → [rulesetId, source filter]. */
export function userRuleOrigins(): Promise<Record<number, [string, string]>> {
  if (!isExtension) return Promise.resolve({});
  origins ??= kv.get<Record<number, [string, string]>>(USER_RULES_KEY, {}).catch(() => ({}));
  return origins;
}

// ── Writing ─────────────────────────────────────────────────────────────────

/** Stores the outcome of compiling a source; a failed download keeps the previous data. */
export async function storeResult(result: CompileResult, now = Date.now()): Promise<void> {
  const before = await readSource(result.id);
  const next: StoredSource = result.data
    ? { data: result.data, fetchedAt: now, checkedAt: now }
    : {
        ...before,
        checkedAt: now,
        error: result.error ?? 'Unknown error',
        // Messages from the offscreen document: keep only a well-formed key.
        errorText: isText(result.errorText) ? result.errorText : undefined,
      };
  await kv.set(userDataKey(result.id), next);
}

/**
 * Sources that need compiling: stale or unformatted subscriptions, and My filters in an old format or from
 * before `$popup` filters or newer syntax were applied (subscriptions get theirs with the daily download).
 */
export async function staleJobs(force = false, now = Date.now()): Promise<CompileJob[]> {
  const settings = await getUserFilters();
  const jobs: CompileJob[] = [];
  const mine = await readSource(MINE);
  const current =
    mine.data?.format === USER_FORMAT &&
    (mine.data.syntax ?? 0) >= USER_SYNTAX &&
    mine.data.popups &&
    (!import.meta.env.FIREFOX || mine.data.html);
  if (settings.text.trim() && !current) jobs.push({ id: MINE, text: settings.text, trusted: true });
  for (const sub of settings.subscriptions) {
    if (!sub.enabled) continue;
    const stored = await readSource(sub.id);
    const fresh = stored.data?.format === USER_FORMAT && now - (stored.checkedAt ?? 0) < REFRESH_AFTER_MS;
    if (force || !fresh) jobs.push({ id: sub.id, url: sub.url, trusted: false });
  }
  return jobs;
}

