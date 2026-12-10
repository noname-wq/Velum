/**
 * Sync through the browser account (`storage.sync`), background side. Off
 * unless the user turns it on; the background is the only writer.
 *
 * - A change to the user's choices in `storage.local` is pushed a few seconds
 *   later (one write of meta plus chunks) when its snapshot differs from the
 *   one last synced.
 * - A change from another browser (`storage.onChanged`, area `sync`) is
 *   pulled once all its chunks have arrived and their hash checks out, then
 *   validated like a backup file and applied in one local write.
 * - The last writer wins, for the whole snapshot. Hashes are compared, so an
 *   applied pull is never pushed back. No device identifiers are stored.
 * - Turning sync off removes Velum's data from the browser account.
 */
import { browser } from 'wxt/browser';
import { kv } from '../platform/ext';
import { USER_FILTERS_KEY } from '../engine/user-filters-core';
import { KEYS } from './settings';
import { getPolicy } from './managed';
import { applySnapshot, readSnapshot } from './backup';
import {
  decodeFromSync,
  DEFAULT_SYNC_STATE,
  encodeForSync,
  isSyncKey,
  isSyncMessage,
  isSyncMeta,
  snapshotHash,
  staleChunkKeys,
  SYNC_META_KEY,
  SYNC_STATE_KEY,
  SyncTooLargeError,
  type SyncState,
} from './backup-core';

/** Local keys whose changes are pushed. */
const SYNCED_KEYS = [KEYS.settings, KEYS.sites, KEYS.lists, USER_FILTERS_KEY];
/** Wait for a burst of changes (typing a site's settings, a list import) to settle. */
const PUSH_DELAY_MS = 3000;

const readState = async (): Promise<SyncState> => ({ ...DEFAULT_SYNC_STATE, ...(await kv.get<Partial<SyncState>>(SYNC_STATE_KEY, {})) });

async function patchState(patch: Partial<SyncState>): Promise<SyncState> {
  const next = { ...(await readState()), ...patch };
  await kv.set(SYNC_STATE_KEY, next);
  return next;
}

/**
 * What went wrong, for `SyncState`: `error` as written (the background loads no
 * messages), `errorText` for the dashboard to show in the interface language.
 */
function failure(err: unknown): Pick<SyncState, 'error' | 'errorText'> {
  if (err instanceof SyncTooLargeError) return { error: err.message, errorText: err.text };
  const error = String((err as Error)?.message ?? 'unknown error').slice(0, 300);
  return { error: `Sync failed: ${error}`, errorText: { key: 'sync_err_failed', vars: { error } } };
}

/** Writes this browser's snapshot to the account if it changed since the last sync. */
async function push(force = false): Promise<void> {
  const state = await readState();
  if (!state.enabled || !(await getPolicy()).allowSync) return;
  const snapshot = await readSnapshot();
  const hash = await snapshotHash(snapshot);
  if (!force && hash === state.localHash && !state.error) return;
  const { meta, items } = await encodeForSync(snapshot);
  if (!force && meta.hash === state.remoteHash) {
    await patchState({ localHash: hash, error: undefined, errorText: undefined });
    return;
  }
  // Record what is being written first, so its own change event is not pulled.
  await patchState({ localHash: hash, remoteHash: meta.hash });
  await browser.storage.sync.set(items);
  const stale = staleChunkKeys(Object.keys(await browser.storage.sync.get(null)), meta.chunks);
  if (stale.length) await browser.storage.sync.remove(stale);
  await patchState({ syncedAt: meta.updatedAt, error: undefined, errorText: undefined });
}

/** Applies the snapshot in the account if it is complete and differs from the last one seen. */
async function pull(force = false): Promise<'applied' | 'unchanged' | 'empty' | 'incomplete'> {
  const state = await readState();
  // An organisation's policy may turn sync off: nothing moves, and the account's data is left alone.
  if (!state.enabled || !(await getPolicy()).allowSync) return 'unchanged';
  const items = await browser.storage.sync.get(null);
  const meta = items[SYNC_META_KEY];
  if (!isSyncMeta(meta)) return 'empty';
  if (!force && meta.hash === state.remoteHash) return 'unchanged';
  const snapshot = await decodeFromSync(meta, items);
  if (!snapshot) return 'incomplete';
  // Recorded before the write, so the local change it causes is not pushed back.
  await patchState({ localHash: await snapshotHash(snapshot), remoteHash: meta.hash });
  await applySnapshot(snapshot);
  await patchState({ syncedAt: meta.updatedAt, error: undefined, errorText: undefined });
  return 'applied';
}

async function disable(): Promise<void> {
  await kv.set(SYNC_STATE_KEY, DEFAULT_SYNC_STATE);
  const keys = Object.keys(await browser.storage.sync.get(null)).filter(isSyncKey);
  if (keys.length) await browser.storage.sync.remove(keys);
}

/**
 * Starts sync. `run` serialises jobs with the engine's queue, so a pull and
 * the engine sync it triggers never interleave with a push.
 */
export function startSync(run: (label: string, job: () => Promise<void>) => void): void {
  const guarded = (label: string, job: () => Promise<unknown>) =>
    run(label, async () => {
      try {
        await job();
      } catch (err) {
        console.error('[velum] sync', err);
        await patchState(failure(err)).catch(() => {});
      }
    });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedulePush = () => {
    clearTimeout(timer);
    timer = setTimeout(() => guarded('sync push', () => push()), PUSH_DELAY_MS);
  };

  browser.storage.onChanged.addListener((changes, area) => {
    const keys = Object.keys(changes);
    if (area === 'local' && keys.some((k) => SYNCED_KEYS.includes(k))) schedulePush();
    if (area === 'sync' && keys.some(isSyncKey)) guarded('sync pull', () => pull());
    // A policy that allowed sync again: catch up as at start.
    if (area === 'managed') guarded('sync policy', async () => {
      if ((await pull()) !== 'applied') await push();
    });
  });

  browser.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
    // Only extension pages (the dashboard) may change sync.
    if (!isSyncMessage(msg) || sender.id !== browser.runtime.id || !sender.url?.startsWith(browser.runtime.getURL('/'))) return;
    run(msg.type, async () => {
      try {
        if (msg.type !== 'sync:disable' && !(await getPolicy()).allowSync) {
          sendResponse({ ok: false, error: 'Sync is turned off by your organisation.', errorText: { key: 'managed_sync_off' } });
          return;
        }
        if (msg.type === 'sync:disable') await disable();
        else if (msg.type === 'sync:enable') {
          await kv.set(SYNC_STATE_KEY, { enabled: true } satisfies SyncState);
          if (msg.start === 'pull' && (await pull(true)) === 'applied') await push();
          else await push(true);
        } else if ((await pull()) !== 'applied') await push();
        sendResponse({ ok: true });
      } catch (err) {
        const failed = failure(err);
        await patchState(failed).catch(() => {});
        sendResponse({ ok: false, ...failed });
      }
    });
    return true;
  });

  // Catch up with what changed while the browser was closed: theirs first, then ours.
  guarded('sync start', async () => {
    if ((await pull()) !== 'applied') await push();
  });
}
