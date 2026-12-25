/**
 * Backups and sync, pure side: the snapshot of what the user chose, its strict
 * validator, the backup file format (optionally encrypted) and the chunked,
 * compressed form kept in `storage.sync`.
 *
 * A snapshot holds the user's choices only: global settings, per-site settings,
 * list switches and the user's filters as written (text and subscription
 * addresses). Compiled data, counters, logs and filter updates are derived or
 * local, and never leave the device this way.
 *
 * Backup files and synced data both come from outside this browser profile, so
 * every field is checked (`validateSnapshot`) before anything is stored.
 * Uses Web Crypto and compression streams only: runs in pages, the service
 * worker and Node.
 */
import { CATALOG } from '../lists/catalog';
import { LANGUAGE_PREFS, TextError, type LanguagePref, type MessageKey, type Text } from '../i18n';
import { isTweakId } from '../lists/tweaks';
import { isSafeSelector, MAX_RULES_PER_SITE } from '../engine/zapper-core';
import {
  DEFAULT_USER_FILTERS,
  MAX_MINE_BYTES,
  MAX_SUBSCRIPTIONS,
  subscriptionUrl,
  type Subscription,
  type UserFilterSettings,
} from '../engine/user-filters-core';
import {
  DEFAULT_SETTINGS,
  isDefaultSite,
  PROFILES,
  type GlobalSettings,
  type Profile,
  type SiteSettings,
  type Theme,
} from './settings';
import { isHostname } from './hostname';
import { MAX_LEVEL_ALLOW } from '../engine/levels-core';

export { isHostname };

export interface Snapshot {
  settings: GlobalSettings;
  sites: Record<string, SiteSettings>;
  /** List switches that differ from each list's default. */
  lists: Record<string, boolean>;
  userFilters: UserFilterSettings;
}

/** Most sites a snapshot may carry settings for. */
export const MAX_SITES = 20_000;
/** Most request hosts allowed on one site (“Fix this site”). */
export const MAX_ALLOW_PER_SITE = 500;
/** Upper bound on `settings.tweaks` in a snapshot (far above the catalogue). */
const MAX_TWEAKS = 200;

// ── Validation ──────────────────────────────────────────────────────────────

export class SnapshotError extends TextError {}

const fail = (key: MessageKey, vars?: Text['vars']): never => {
  throw new SnapshotError(key, vars);
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const THEMES: readonly Theme[] = ['system', 'light', 'dark'];
const PROFILE_IDS: readonly string[] = PROFILES.map((p) => p.id);
const isProfile = (v: unknown): v is Profile => typeof v === 'string' && PROFILE_IDS.includes(v);

function validateSettings(raw: unknown): GlobalSettings {
  if (!isRecord(raw)) return fail('backup_err_settings_missing');
  const out: GlobalSettings = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof GlobalSettings)[]) {
    const v = raw[key];
    if (v === undefined) continue;
    if (key === 'theme') {
      if (!THEMES.includes(v as Theme)) fail('backup_err_theme');
      out.theme = v as Theme;
    } else if (key === 'language') {
      // A language this version does not know (a newer Velum's) follows the browser.
      if (typeof v !== 'string') fail('backup_err_language');
      out.language = LANGUAGE_PREFS.includes(v as LanguagePref) ? (v as LanguagePref) : 'auto';
    } else if (key === 'defaultProfile') {
      if (!isProfile(v)) fail('backup_err_level');
      out.defaultProfile = v as Profile;
    } else if (key === 'tweaks') {
      if (!Array.isArray(v) || v.length > MAX_TWEAKS || !v.every((t) => typeof t === 'string')) fail('backup_err_tweaks');
      // Tweaks this version does not know (a newer Velum's) are left out.
      out.tweaks = (v as string[]).filter(isTweakId);
    } else if (key === 'levelAllow') {
      if (!Array.isArray(v) || v.length > MAX_LEVEL_ALLOW || !v.every(isHostname)) fail('backup_err_level_allow');
      out.levelAllow = [...new Set(v as string[])].sort();
    } else {
      if (typeof v !== 'boolean') fail('backup_err_setting', { key });
      (out as unknown as Record<string, boolean>)[key] = v as boolean;
    }
  }
  return out;
}

function validateSite(host: string, raw: unknown): SiteSettings {
  const shown = host.slice(0, 80);
  if (!isHostname(host)) fail('backup_err_site_address', { host: shown });
  if (!isRecord(raw) || typeof raw.enabled !== 'boolean') return fail('backup_err_site', { host });
  const site: SiteSettings = { enabled: raw.enabled };
  if (raw.profile !== undefined) {
    if (!isProfile(raw.profile)) fail('backup_err_site_level', { host });
    site.profile = raw.profile as Profile;
  }
  if (raw.allow !== undefined) {
    if (!Array.isArray(raw.allow) || raw.allow.length > MAX_ALLOW_PER_SITE || !raw.allow.every(isHostname)) {
      fail('backup_err_site_allow', { host });
    }
    if ((raw.allow as string[]).length) site.allow = [...new Set(raw.allow as string[])];
  }
  if (raw.levelAllow !== undefined) {
    if (!Array.isArray(raw.levelAllow) || raw.levelAllow.length > MAX_LEVEL_ALLOW || !raw.levelAllow.every(isHostname)) {
      fail('backup_err_site_level_allow', { host });
    }
    if ((raw.levelAllow as string[]).length) site.levelAllow = [...new Set(raw.levelAllow as string[])].sort();
  }
  for (const key of ['cosmetics', 'scriptlets', 'autoReject'] as const) {
    if (raw[key] === undefined || raw[key] === true) continue;
    if (raw[key] !== false) fail('backup_err_site_switch', { key, host });
    site[key] = false;
  }
  if (raw.hide !== undefined) {
    if (!Array.isArray(raw.hide) || raw.hide.length > MAX_RULES_PER_SITE || !raw.hide.every(isSafeSelector)) {
      fail('backup_err_site_hide', { host });
    }
    if ((raw.hide as string[]).length) site.hide = [...new Set(raw.hide as string[])];
  }
  return site;
}

function validateSites(raw: unknown): Record<string, SiteSettings> {
  if (raw === undefined) return {};
  if (!isRecord(raw)) return fail('backup_err_sites');
  const entries = Object.entries(raw);
  if (entries.length > MAX_SITES) fail('backup_err_too_many_sites', { max: MAX_SITES });
  const out: Record<string, SiteSettings> = {};
  for (const [host, value] of entries) {
    const site = validateSite(host, value);
    if (!isDefaultSite(site)) out[host] = site;
  }
  return out;
}

const LIST_DEFAULTS = new Map(CATALOG.map((l) => [l.id, l.defaultEnabled]));

/** List switches; lists this version does not know are dropped, defaults are not stored. */
function validateLists(raw: unknown): Record<string, boolean> {
  if (raw === undefined) return {};
  if (!isRecord(raw)) return fail('backup_err_lists');
  const out: Record<string, boolean> = {};
  for (const [id, v] of Object.entries(raw)) {
    if (typeof v !== 'boolean') fail('backup_err_lists');
    const def = LIST_DEFAULTS.get(id);
    if (def !== undefined && def !== v) out[id] = v as boolean;
  }
  return out;
}

function validateSubscription(raw: unknown): Subscription {
  if (!isRecord(raw)) return fail('backup_err_subscription');
  const { id, url, title, enabled, addedAt } = raw;
  if (typeof id !== 'string' || !/^[a-z0-9]{1,16}$/.test(id)) fail('backup_err_subscription_id');
  const parsed = typeof url === 'string' ? subscriptionUrl(url) : null;
  if (!parsed || parsed.href.length > 2048) return fail('backup_err_subscription_url');
  if (typeof enabled !== 'boolean') fail('backup_err_subscription_switch');
  return {
    id: id as string,
    url: parsed.href,
    title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 120) : parsed.hostname,
    enabled: enabled as boolean,
    addedAt: typeof addedAt === 'number' && Number.isFinite(addedAt) ? addedAt : 0,
  };
}

function validateUserFilters(raw: unknown): UserFilterSettings {
  if (raw === undefined) return { ...DEFAULT_USER_FILTERS };
  if (!isRecord(raw)) return fail('backup_err_mine');
  const enabled = raw.enabled ?? true;
  const text = raw.text ?? '';
  const subs = raw.subscriptions ?? [];
  if (typeof enabled !== 'boolean') fail('backup_err_mine_switch');
  if (typeof text !== 'string') fail('backup_err_mine');
  if (new TextEncoder().encode(text as string).length > MAX_MINE_BYTES) fail('backup_err_mine_too_large');
  if (!Array.isArray(subs) || subs.length > MAX_SUBSCRIPTIONS) return fail('backup_err_subscriptions');
  const subscriptions = subs.map(validateSubscription);
  if (new Set(subscriptions.map((s) => s.id)).size !== subscriptions.length) fail('backup_err_subscription_same_id');
  if (new Set(subscriptions.map((s) => s.url)).size !== subscriptions.length) fail('backup_err_subscription_twice');
  return { enabled: enabled as boolean, text: text as string, subscriptions };
}

/**
 * Checks a snapshot from a backup file or from sync, field by field, and
 * returns a clean copy: unknown fields and lists are dropped, defaults are
 * filled in, anything malformed throws `SnapshotError`.
 */
export function validateSnapshot(raw: unknown): Snapshot {
  if (!isRecord(raw)) return fail('backup_err_not_backup');
  return {
    settings: validateSettings(raw.settings),
    sites: validateSites(raw.sites),
    lists: validateLists(raw.lists),
    userFilters: validateUserFilters(raw.userFilters),
  };
}

export interface SnapshotSummary {
  sites: number;
  pausedSites: number;
  hiddenElements: number;
  lists: number;
  myFilters: number;
  subscriptions: number;
}

/** What a snapshot holds, for the confirmation before an import. */
export function summarize(s: Snapshot): SnapshotSummary {
  const sites = Object.values(s.sites);
  return {
    sites: sites.length,
    pausedSites: sites.filter((x) => !x.enabled).length,
    hiddenElements: sites.reduce((n, x) => n + (x.hide?.length ?? 0), 0),
    lists: Object.keys(s.lists).length,
    myFilters: s.userFilters.text.split('\n').filter((l) => l.trim() && !/^\s*!/.test(l)).length,
    subscriptions: s.userFilters.subscriptions.length,
  };
}

// ── Canonical form and hash ─────────────────────────────────────────────────

/** JSON with object keys sorted, so equal snapshots give equal text on every device. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    isRecord(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v,
  );
}

const toBase64 = (bytes: Uint8Array) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

const fromBase64 = (text: string): Uint8Array<ArrayBuffer> => {
  const s = atob(text);
  const out = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
};

export async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Hash of a snapshot's canonical form. */
export const snapshotHash = (s: Snapshot) => sha256Hex(canonicalJson(s));

// ── Backup files ────────────────────────────────────────────────────────────

export const BACKUP_FORMAT = 'velum-backup';
export const BACKUP_VERSION = 1;
/** PBKDF2-SHA-256 work factor (OWASP 2023 recommendation). */
export const PBKDF2_ITERATIONS = 600_000;
const MAX_ITERATIONS = 10_000_000;
/** Largest backup file read (My filters alone may hold 1 MB). */
export const MAX_BACKUP_BYTES = 8 * 1024 * 1024;

interface BackupHeader {
  format: typeof BACKUP_FORMAT;
  version: number;
  createdAt: string;
  /** Velum version that wrote the file. */
  app: string;
}

export interface PlainBackup extends BackupHeader {
  encrypted: false;
  data: Snapshot;
}

export interface EncryptedBackup extends BackupHeader {
  encrypted: true;
  kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: number; salt: string };
  cipher: { name: 'AES-GCM'; iv: string };
  /** Base64 AES-GCM ciphertext of the snapshot's JSON. */
  data: string;
}

export type BackupFile = PlainBackup | EncryptedBackup;

export class BackupPasswordError extends TextError {}

async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFC')), 'PBKDF2', false, [
    'deriveKey',
  ]);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/**
 * The header fields bound to the ciphertext as AES-GCM additional data, so
 * the KDF parameters or format cannot be swapped without failing decryption.
 */
const associatedData = (f: Pick<EncryptedBackup, 'format' | 'version' | 'kdf' | 'cipher'>) =>
  new TextEncoder().encode(canonicalJson({ format: f.format, version: f.version, kdf: f.kdf, cipher: f.cipher }));

/** Builds a backup file; encrypted with `password` when one is given. */
export async function createBackup(
  snapshot: Snapshot,
  options: { password?: string; app: string; now?: Date; iterations?: number },
): Promise<BackupFile> {
  const header: BackupHeader = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: (options.now ?? new Date()).toISOString(),
    app: options.app,
  };
  if (!options.password) return { ...header, encrypted: false, data: snapshot };
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const iterations = options.iterations ?? PBKDF2_ITERATIONS;
  const kdf = { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: toBase64(salt) } as const;
  const cipher = { name: 'AES-GCM', iv: toBase64(iv) } as const;
  const key = await deriveKey(options.password, salt, iterations);
  const plain = new TextEncoder().encode(JSON.stringify(snapshot));
  const data = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: associatedData({ format: BACKUP_FORMAT, version: BACKUP_VERSION, kdf, cipher }) },
      key,
      plain,
    ),
  );
  return { ...header, encrypted: true, kdf, cipher, data: toBase64(data) };
}

/** Parses a backup file's text far enough to tell whether it needs a password. */
export function readBackupFile(text: string): BackupFile {
  if (text.length > MAX_BACKUP_BYTES) fail('backup_err_file_too_large');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail('backup_err_not_backup');
  }
  if (!isRecord(raw) || raw.format !== BACKUP_FORMAT) return fail('backup_err_not_backup');
  if (raw.version !== BACKUP_VERSION) fail('backup_err_newer');
  if (raw.encrypted === true) {
    const { kdf, cipher, data } = raw;
    if (
      !isRecord(kdf) ||
      kdf.name !== 'PBKDF2' ||
      kdf.hash !== 'SHA-256' ||
      typeof kdf.iterations !== 'number' ||
      !Number.isInteger(kdf.iterations) ||
      kdf.iterations < 100_000 ||
      kdf.iterations > MAX_ITERATIONS ||
      typeof kdf.salt !== 'string' ||
      !isRecord(cipher) ||
      cipher.name !== 'AES-GCM' ||
      typeof cipher.iv !== 'string' ||
      typeof data !== 'string'
    ) {
      fail('backup_err_encryption');
    }
  } else if (raw.encrypted !== false) {
    fail('backup_err_not_backup');
  }
  return raw as unknown as BackupFile;
}

/** The validated snapshot in a backup file; `password` is needed when it is encrypted. */
export async function openBackup(file: BackupFile, password?: string): Promise<Snapshot> {
  if (!file.encrypted) return validateSnapshot(file.data);
  if (!password) throw new BackupPasswordError('backup_err_password_needed');
  let plain: ArrayBuffer;
  try {
    const key = await deriveKey(password, fromBase64(file.kdf.salt), file.kdf.iterations);
    plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(file.cipher.iv), additionalData: associatedData(file) },
      key,
      fromBase64(file.data),
    );
  } catch {
    // AES-GCM authenticates: a wrong password and a damaged file look the same.
    throw new BackupPasswordError('backup_err_password_wrong');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(plain));
  } catch {
    return fail('backup_err_damaged');
  }
  return validateSnapshot(raw);
}

export const backupFileName = (now = new Date()) => `velum-backup-${now.toISOString().slice(0, 10)}.json`;

// ── Sync storage ────────────────────────────────────────────────────────────

/** `storage.sync` key of the description of what is stored. */
export const SYNC_META_KEY = 'velum:meta';
export const syncChunkKey = (i: number) => `velum:${i}`;
export const isSyncKey = (key: string) => key.startsWith('velum:');
export const SYNC_FORMAT = 1;

/**
 * Browser limits: 8,192 bytes per item (key plus JSON value) and 102,400 in
 * all (Chrome and Firefox). Chunks leave room for the key and quotes; the
 * total leaves room for the meta item.
 */
export const SYNC_CHUNK_CHARS = 8000;
export const SYNC_MAX_BYTES = 100_000;

export interface SyncMeta {
  format: typeof SYNC_FORMAT;
  /** `snapshotHash` of the stored snapshot. */
  hash: string;
  chunks: number;
  /** When it was written (ms); shown in Settings. */
  updatedAt: number;
}

export function isSyncMeta(v: unknown): v is SyncMeta {
  return (
    isRecord(v) &&
    v.format === SYNC_FORMAT &&
    typeof v.hash === 'string' &&
    /^[0-9a-f]{64}$/.test(v.hash) &&
    typeof v.chunks === 'number' &&
    Number.isInteger(v.chunks) &&
    v.chunks > 0 &&
    v.chunks * SYNC_CHUNK_CHARS <= SYNC_MAX_BYTES &&
    typeof v.updatedAt === 'number'
  );
}

export class SyncTooLargeError extends TextError {}

async function pipe(bytes: Uint8Array<ArrayBuffer>, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

/** The items to write to `storage.sync` for a snapshot: gzip, base64, chunked, plus meta. */
export async function encodeForSync(snapshot: Snapshot, now = Date.now()): Promise<{ meta: SyncMeta; items: Record<string, unknown> }> {
  const text = canonicalJson(snapshot);
  const packed = toBase64(await pipe(new TextEncoder().encode(text), new CompressionStream('gzip')));
  const chunks: string[] = [];
  for (let i = 0; i < packed.length; i += SYNC_CHUNK_CHARS) chunks.push(packed.slice(i, i + SYNC_CHUNK_CHARS));
  if (packed.length + 512 > SYNC_MAX_BYTES) {
    throw new SyncTooLargeError('sync_err_too_large');
  }
  const meta: SyncMeta = { format: SYNC_FORMAT, hash: await sha256Hex(text), chunks: chunks.length, updatedAt: now };
  const items: Record<string, unknown> = { [SYNC_META_KEY]: meta };
  chunks.forEach((c, i) => (items[syncChunkKey(i)] = c));
  return { meta, items };
}

/**
 * The snapshot stored in sync, or null while it is incomplete (sync delivers
 * items one by one, so the meta can arrive before its chunks). Throws
 * `SnapshotError` for data that is complete but invalid.
 */
export async function decodeFromSync(meta: SyncMeta, items: Record<string, unknown>): Promise<Snapshot | null> {
  const chunks: string[] = [];
  for (let i = 0; i < meta.chunks; i++) {
    const c = items[syncChunkKey(i)];
    if (typeof c !== 'string') return null;
    chunks.push(c);
  }
  let text: string;
  try {
    text = new TextDecoder().decode(await pipe(fromBase64(chunks.join('')), new DecompressionStream('gzip')));
  } catch {
    return null;
  }
  if ((await sha256Hex(text)) !== meta.hash) return null;
  return validateSnapshot(JSON.parse(text));
}

/** Chunk keys left over from a larger earlier snapshot. */
export const staleChunkKeys = (keys: Iterable<string>, chunks: number) =>
  [...keys].filter((k) => {
    const m = /^velum:(\d+)$/.exec(k);
    return m !== null && Number(m[1]) >= chunks;
  });

// ── Sync state and messages ─────────────────────────────────────────────────

/** `storage.local`: whether sync is on and how it went (never synced itself). */
export const SYNC_STATE_KEY = 'syncState';

export interface SyncState {
  enabled: boolean;
  /** Hash of the local snapshot as last pushed or pulled; a different one is pushed. */
  localHash?: string;
  /** `SyncMeta.hash` last written or applied; a different one is pulled. */
  remoteHash?: string;
  /** Hashes of a push in flight; they become `localHash` / `remoteHash` once the account holds it. */
  pending?: { local: string; remote: string };
  /** Synced data whose chunks have not all arrived: its `SyncMeta.hash`, and since when (ms). */
  waiting?: { hash: string; since: number };
  /** When this browser last wrote or applied synced data (ms). */
  syncedAt?: number;
  error?: string;
  /** `error` by key, shown in the interface language. */
  errorText?: Text;
}

/**
 * How long incomplete synced data may keep arriving. Until then it is never
 * overwritten; after that it counts as damaged (two browsers wrote at once).
 */
export const SYNC_ARRIVAL_MS = 24 * 60 * 60_000;

export const DEFAULT_SYNC_STATE: SyncState = { enabled: false };

/**
 * Dashboard → background. `sync:enable` starts with this browser's settings
 * (`push`) or with those already in the browser account (`pull`).
 */
export type SyncMessage =
  | { type: 'sync:enable'; start: 'push' | 'pull' }
  | { type: 'sync:disable' }
  | { type: 'sync:now' };

export function isSyncMessage(msg: unknown): msg is SyncMessage {
  if (!isRecord(msg)) return false;
  if (msg.type === 'sync:enable') return msg.start === 'push' || msg.start === 'pull';
  return msg.type === 'sync:disable' || msg.type === 'sync:now';
}
