/**
 * Import from uBlock Origin, pure side: reads the file its “Back up to file”
 * writes and works out what it adds to a Velum snapshot.
 *
 * An import only adds: filters go to the end of My filters, lists become
 * subscriptions (or switch on Velum's own copy), and trusted sites are paused.
 * Nothing the user already has is removed or switched off, and importing the
 * same file again adds nothing. The file is untrusted: every value is checked
 * here, and the merged snapshot goes through `validateSnapshot` as well.
 */
import { CATALOG } from '../lists/catalog';
import { TextError } from '../i18n';
import { MAX_SUBSCRIPTIONS, subscriptionUrl, type Subscription } from '../engine/user-filters-core';
import { MAX_BACKUP_BYTES, validateSnapshot, type Snapshot } from './backup-core';
import { isHostname } from './hostname';

/**
 * uBlock Origin's list keys (`assets/assets.json`) and Velum's list for the
 * same job. Some are close relatives, not the same list: Velum's language
 * lists include the EasyList ones, and its uBlock filters stand for the whole
 * “uBlock filters” group.
 */
const LIST_KEYS: Record<string, string> = {
  'ublock-filters': 'ubo-filters',
  'ublock-badware': 'ubo-filters',
  'ublock-quick-fixes': 'ubo-filters',
  'ublock-unbreak': 'ubo-filters',
  'ublock-privacy': 'ubo-privacy',
  easylist: 'easylist',
  easyprivacy: 'easyprivacy',
  'plowe-0': 'peter-lowe',
  'urlhaus-1': 'urlhaus',
  'curben-phishing': 'phishing',
  'adguard-cookies': 'adguard-cookies',
  'ublock-cookies-adguard': 'adguard-cookies',
  'fanboy-cookiemonster': 'adguard-cookies',
  'ublock-cookies-easylist': 'adguard-cookies',
  'adguard-popup-overlays': 'adguard-popups',
  'easylist-newsletters': 'adguard-popups',
  'easylist-notifications': 'adguard-popups',
  'adguard-mobile-app-banners': 'adguard-mobile-app',
  'adguard-widgets': 'adguard-widgets',
  'adguard-social': 'adguard-widgets',
  'fanboy-social': 'adguard-widgets',
  'easylist-chat': 'adguard-widgets',
  'CHN-0': 'adguard-chinese',
  'DEU-0': 'adguard-german',
  'FRA-0': 'adguard-french',
  'JPN-1': 'adguard-japanese',
  'NLD-0': 'adguard-dutch',
  'spa-0': 'adguard-spanish-portuguese',
  'spa-1': 'adguard-spanish-portuguese',
  'TUR-0': 'adguard-turkish',
  'UKR-0': 'adguard-ukrainian',
};

/** uBlock Origin's key for the user's own filters among the selected lists. */
const OWN_FILTERS = 'user-filters';

/** What a uBlock Origin backup holds that Velum can use. */
export interface UblockBackup {
  /** The user's filters, one per line (split filters joined). */
  filters: string;
  /** Whether uBlock Origin applied them. */
  filtersOn: boolean;
  /** Whether it accepted `trusted-*` scriptlets in them. */
  filtersTrusted: boolean;
  /** Selected lists: Velum's list ids. */
  lists: string[];
  /** Selected lists Velum has no counterpart for, by uBlock Origin's key. */
  unknownLists: string[];
  /** Lists the user added by address. */
  subscriptions: { url: string; enabled: boolean }[];
  /** Addresses that cannot be subscribed to. */
  badAddresses: number;
  /** Trusted sites that cover a whole host. */
  trustedSites: string[];
  /** Trusted-site entries for single pages or patterns, which Velum cannot pause. */
  trustedPatterns: string[];
  /** Dynamic filtering and URL rules, and per-site switches the user set. */
  rules: number;
}

const fail = (): never => {
  throw new TextError('ublock_err_not_backup');
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
/** Older versions kept some lists of lines as one string. */
const linesOf = (v: unknown): string[] =>
  (typeof v === 'string' ? v.split(/\r?\n/) : strings(v)).map((l) => l.trim()).filter(Boolean);

/** Filters uBlock Origin lets continue on the next line (` \` and four spaces). */
const joinSplitLines = (text: string) => text.replace(/\r\n?/g, '\n').replace(/[ \t]+\\\n {4}\s*(?=\S)/g, '');

/** Trusted-site entries for the browser's and uBlock Origin's own pages. */
const isInternal = (line: string) => line === 'behind-the-scene' || /^[a-z-]+-scheme$/.test(line);

/** The host a trusted-site entry covers as a whole: `site`, or `https://site/*`; null for anything narrower. */
function trustedHost(line: string): string | null {
  const host = /^(?:(?:\*|https?):\/\/)?([^/*:]+|\[[0-9a-f:.]+\])(?:\/\*?)?$/i.exec(line)?.[1];
  // `https://site/` is the home page only.
  if (!host || (line.includes('/') && !line.endsWith('/*'))) return null;
  try {
    const name = new URL(`http://${host}`).hostname;
    return isHostname(name) ? name : null;
  } catch {
    return null;
  }
}

/** Rules other than those uBlock Origin sets itself. */
const countRules = (v: unknown) =>
  linesOf(v).filter((l) => !/(^|\s)behind-the-scene(\s|$)/.test(l) && l !== 'no-csp-reports: * true').length;

/** Reads a backup file of uBlock Origin; throws a `TextError` for anything else. */
export function readUblockBackup(text: string): UblockBackup {
  if (text.length > MAX_BACKUP_BYTES) throw new TextError('ublock_err_too_large');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail();
  }
  // The same checks as uBlock Origin's own restore.
  if (!isRecord(raw) || !isRecord(raw.userSettings)) return fail();
  if (!Array.isArray(raw.whitelist) && typeof raw.netWhitelist !== 'string') return fail();
  if (!Array.isArray(raw.selectedFilterLists) && !isRecord(raw.filterLists)) return fail();

  const settings = raw.userSettings;
  const selected = Array.isArray(raw.selectedFilterLists) ? new Set(strings(raw.selectedFilterLists)) : null;
  const byUrl = new Map(CATALOG.map((l) => [l.url, l.id]));
  const lists = new Set<string>();
  const unknownLists: string[] = [];
  const subscriptions = new Map<string, boolean>();
  let badAddresses = 0;

  const isAddress = (key: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(key);
  const addAddress = (address: string, enabled: boolean) => {
    const url = subscriptionUrl(address)?.href;
    if (!url || url.length > 2048) {
      badAddresses++;
      return;
    }
    const known = byUrl.get(url);
    if (!known) subscriptions.set(url, enabled || !!subscriptions.get(url));
    else if (enabled) lists.add(known);
  };

  const imported = new Set([...linesOf(settings.importedLists), ...linesOf(settings.externalLists), ...linesOf(raw.externalLists)]);
  for (const address of imported) if (isAddress(address)) addAddress(address, selected?.has(address) ?? true);
  for (const key of selected ?? []) {
    if (key === OWN_FILTERS || imported.has(key)) continue;
    if (isAddress(key)) addAddress(key, true);
    else if (Object.hasOwn(LIST_KEYS, key)) lists.add(LIST_KEYS[key]!);
    else unknownLists.push(key.slice(0, 60));
  }

  const trustedSites = new Set<string>();
  const trustedPatterns: string[] = [];
  for (const line of linesOf(Array.isArray(raw.whitelist) ? raw.whitelist : raw.netWhitelist)) {
    if (line.startsWith('#') || isInternal(line)) continue;
    const host = trustedHost(line);
    if (host) trustedSites.add(host);
    else trustedPatterns.push(line);
  }

  return {
    filters: joinSplitLines(Array.isArray(raw.userFilters) ? strings(raw.userFilters).join('\n') : typeof raw.userFilters === 'string' ? raw.userFilters : ''),
    filtersOn: selected?.has(OWN_FILTERS) ?? true,
    filtersTrusted: settings.userFiltersTrusted === true,
    lists: [...lists],
    unknownLists,
    subscriptions: [...subscriptions].map(([url, enabled]) => ({ url, enabled })),
    badAddresses,
    trustedSites: [...trustedSites],
    trustedPatterns,
    rules: countRules(raw.dynamicFilteringString) + countRules(raw.urlFilteringString) + countRules(raw.hostnameSwitchesString),
  };
}

/** A line that holds a filter, not a comment, a header or a directive. */
const isFilter = (line: string) => !!line && !line.startsWith('!') && !line.startsWith('[') && !(line.startsWith('#') && !/^#@?[#?$%]/.test(line));

/** Scriptlets uBlock Origin runs from the user's filters only when told to trust them. */
const isTrustedScriptlet = (line: string) => /##\+js\(\s*trusted-/.test(line);

export interface UblockPlan {
  /** The snapshot with everything added. */
  snapshot: Snapshot;
  /** Filters added to My filters, without the ones that are off. */
  filters: number;
  /** Filters added as comments, because uBlock Origin did not apply them. */
  filtersOff: number;
  /** Velum's lists switched on (ids). */
  lists: string[];
  subscriptions: Subscription[];
  /** Subscriptions left out because of `MAX_SUBSCRIPTIONS`. */
  subscriptionsOver: number;
  /** Sites newly paused. */
  sites: string[];
}

export interface PlanOptions {
  now: number;
  newId: () => string;
  /** Addresses already subscribed to, an organisation's included. */
  subscribed: ReadonlySet<string>;
}

/** What importing a backup adds to `current`. */
export function planUblockImport(backup: UblockBackup, current: Snapshot, { now, newId, subscribed }: PlanOptions): UblockPlan {
  // My filters: comments and `!#if` blocks stay around the filters that are new.
  const have = new Set(current.userFilters.text.split(/\r?\n/).map((l) => l.trim()));
  let filters = 0;
  let filtersOff = 0;
  const lines = backup.filters.split('\n').flatMap((raw) => {
    const line = raw.trim();
    if (!isFilter(line)) return [line];
    const off = !backup.filtersOn || (isTrustedScriptlet(line) && !backup.filtersTrusted);
    const written = off ? `! ${line}` : line;
    if (have.has(line) || have.has(written)) return [];
    have.add(written);
    if (off) filtersOff++;
    else filters++;
    return [written];
  });
  let text = current.userFilters.text;
  if (filters || filtersOff) {
    const added = `! Imported from uBlock Origin, ${new Date(now).toISOString().slice(0, 10)}\n${lines.join('\n').trim()}\n`;
    text = text.trim() ? `${text.trimEnd()}\n\n${added}` : added;
  }

  const lists = backup.lists.filter((id) => !(current.lists[id] ?? CATALOG.find((l) => l.id === id)?.defaultEnabled));

  const known = new Set([...subscribed, ...current.userFilters.subscriptions.map((s) => s.url)]);
  const fresh = backup.subscriptions.filter((s) => !known.has(s.url));
  const room = Math.max(0, MAX_SUBSCRIPTIONS - current.userFilters.subscriptions.length);
  const subscriptions = fresh.slice(0, room).map(({ url, enabled }): Subscription => {
    const { hostname, pathname } = new URL(url);
    const file = pathname.split('/').filter(Boolean).at(-1);
    return { id: newId(), url, title: (file ? `${hostname} – ${file}` : hostname).slice(0, 120), enabled, addedAt: now };
  });

  const sites = backup.trustedSites.filter((h) => current.sites[h]?.enabled !== false);

  return {
    snapshot: validateSnapshot({
      settings: current.settings,
      sites: { ...current.sites, ...Object.fromEntries(sites.map((h) => [h, { ...current.sites[h], enabled: false }])) },
      lists: { ...current.lists, ...Object.fromEntries(lists.map((id) => [id, true])) },
      userFilters: { ...current.userFilters, text, subscriptions: [...current.userFilters.subscriptions, ...subscriptions] },
    }),
    filters,
    filtersOff,
    lists,
    subscriptions,
    subscriptionsOver: fresh.length - subscriptions.length,
    sites,
  };
}
