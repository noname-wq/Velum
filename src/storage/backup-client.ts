/**
 * Backups and sync, dashboard side: export and import of backup files, and
 * the sync switch (the background does the syncing; see `sync.ts`).
 */
import { browser } from 'wxt/browser';
import { isAndroid, isExtension, kv, versionLabel } from '../platform/ext';
import { isText, TextError } from '../i18n';
import { applySnapshot, mineNeedsCompile, readSnapshot } from './backup';
import {
  backupFileName,
  createBackup,
  DEFAULT_SYNC_STATE,
  isSyncMeta,
  openBackup,
  readBackupFile,
  SYNC_META_KEY,
  SYNC_STATE_KEY,
  type BackupFile,
  type Snapshot,
  type SyncMessage,
  type SyncMeta,
  type SyncState,
} from './backup-core';
import { newSubscriptionId } from '../engine/user-filters-core';
import { getUserFilters } from '../engine/user-filters-data';
import { planUblockImport, readUblockBackup, type UblockBackup, type UblockPlan } from './ublock-import-core';

export { SYNC_STATE_KEY };

/** Builds a backup of this profile and offers it as a download. */
export async function exportBackup(password?: string): Promise<string> {
  const file = await createBackup(await readSnapshot(), { password, app: versionLabel() });
  const name = backupFileName();
  const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  return name;
}

/** Reads a picked file far enough to tell whether it needs a password. */
export async function readBackup(file: File): Promise<BackupFile> {
  return readBackupFile(await file.text());
}

export { openBackup };

/**
 * Replaces this profile's choices with a backup's. My filters are compiled
 * here first, so they apply at once; subscriptions download again.
 */
export async function importSnapshot(snapshot: Snapshot): Promise<void> {
  let compiled;
  if (isExtension && (await mineNeedsCompile(snapshot))) {
    const { compileFilters } = await import('../engine/user-filters-compile');
    compiled = await compileFilters(snapshot.userFilters.text, { trusted: true });
  }
  await applySnapshot(snapshot, compiled);
  if (isExtension) {
    // Where the background cannot compile (Firefox), download subscriptions from here.
    const { refreshIfStale } = await import('../engine/user-filters-client');
    void refreshIfStale();
  }
}

// ── Import from uBlock Origin ───────────────────────────────────────────────

export const readUblock = async (file: File): Promise<UblockBackup> => readUblockBackup(await file.text());

/** What a uBlock Origin backup would add to this profile as it is now. */
export async function planUblock(backup: UblockBackup): Promise<UblockPlan> {
  const [current, filters] = await Promise.all([readSnapshot(), getUserFilters()]);
  return planUblockImport(backup, current, {
    now: Date.now(),
    newId: newSubscriptionId,
    // Managed subscriptions count as present too.
    subscribed: new Set(filters.subscriptions.map((s) => s.url)),
  });
}

/** Adds a uBlock Origin backup, planned anew: something may have changed since the preview. */
export async function importUblock(backup: UblockBackup): Promise<void> {
  await importSnapshot((await planUblock(backup)).snapshot);
}

// ── Sync ────────────────────────────────────────────────────────────────────

export const readSyncState = async (): Promise<SyncState> => ({
  ...DEFAULT_SYNC_STATE,
  ...(await kv.get<Partial<SyncState>>(SYNC_STATE_KEY, {})),
});

/** Whether browser sync is available (Firefox without an account still has the area). */
/** Firefox for Android has `storage.sync` but never syncs it with the account. */
export const canSync = () => isExtension && !isAndroid && !!browser.storage?.sync;

/** What another browser has already put in the account, if anything. */
export async function syncedData(): Promise<SyncMeta | null> {
  if (!canSync()) return null;
  const meta = (await browser.storage.sync.get(SYNC_META_KEY))[SYNC_META_KEY];
  return isSyncMeta(meta) ? meta : null;
}

async function send(msg: SyncMessage): Promise<void> {
  if (!isExtension) {
    // Design preview: show the switch working.
    const enabled = msg.type === 'sync:enable' || (msg.type === 'sync:now' && (await readSyncState()).enabled);
    await kv.set(SYNC_STATE_KEY, enabled ? { enabled, syncedAt: Date.now() } : DEFAULT_SYNC_STATE);
    return;
  }
  const res = (await browser.runtime.sendMessage(msg)) as { ok: boolean; error?: string; errorText?: unknown } | undefined;
  if (res?.ok) return;
  if (isText(res?.errorText)) throw new TextError(res.errorText.key, res.errorText.vars);
  throw res?.error ? new Error(res.error) : new TextError('sync_err_no_answer');
}

export const enableSync = (start: 'push' | 'pull') => send({ type: 'sync:enable', start });
export const disableSync = () => send({ type: 'sync:disable' });
export const syncNow = () => send({ type: 'sync:now' });
