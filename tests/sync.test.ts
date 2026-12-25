import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncMessage } from '@/src/storage/backup-core';

type Items = Record<string, unknown>;
type Changes = Record<string, { oldValue?: unknown; newValue?: unknown }>;

/** The parts of the browser sync uses: storage areas with change events, and messages. */
const fake = vi.hoisted(() => {
  const changed: ((changes: Changes, area: string) => void)[] = [];
  const messages: ((msg: unknown, sender: unknown, reply: (r: unknown) => void) => unknown)[] = [];
  const area = (name: string) => {
    const a = {
      data: {} as Items,
      /** Rejects the next write, as the browser does over its write quota. */
      failNext: false,
      async get(keys: string | string[] | null) {
        const wanted = keys === null ? Object.keys(a.data) : [keys].flat();
        return structuredClone(Object.fromEntries(wanted.filter((k) => k in a.data).map((k) => [k, a.data[k]])));
      },
      async set(items: Items) {
        if (a.failNext) {
          a.failNext = false;
          throw new Error('over quota');
        }
        const changes: Changes = {};
        for (const [k, v] of Object.entries(items)) {
          changes[k] = { oldValue: a.data[k], newValue: v };
          a.data[k] = JSON.parse(JSON.stringify(v));
        }
        for (const fn of changed) fn(changes, name);
      },
      async remove(keys: string | string[]) {
        for (const k of [keys].flat()) delete a.data[k];
      },
    };
    return a;
  };
  const areas = { local: area('local'), sync: area('sync'), managed: area('managed'), session: area('session') };
  const chrome = {
    runtime: {
      id: 'velum',
      getURL: (p: string) => `chrome-extension://velum${p}`,
      onMessage: { addListener: (fn: (typeof messages)[number]) => messages.push(fn) },
    },
    storage: { ...areas, onChanged: { addListener: (fn: (typeof changed)[number]) => changed.push(fn), removeListener() {} } },
  };
  (globalThis as { chrome?: unknown }).chrome = chrome;
  return { ...areas, chrome, changed, messages };
});
vi.mock('wxt/browser', () => ({ browser: fake.chrome }));

const { startSync } = await import('@/src/storage/sync');
const { updateSite } = await import('@/src/storage/settings');
const { SYNC_ARRIVAL_MS } = await import('@/src/storage/backup-core');
const permanent = fake.changed.length;

let queue: Promise<void> = Promise.resolve();
/** (Re)starts the background: a new worker drops the old one's listeners and timers. */
async function startBackground() {
  await queue;
  // Clearing the timers also resets the fake clock.
  const now = Date.now();
  vi.clearAllTimers();
  vi.setSystemTime(now);
  fake.changed.length = permanent;
  fake.messages.length = 0;
  startSync((_label, job) => void (queue = queue.then(job)));
  await queue;
}
const send = (msg: SyncMessage) =>
  new Promise((reply) => fake.messages[0]!(msg, { id: 'velum', url: 'chrome-extension://velum/dashboard.html' }, reply));
/** Lets the delayed push run. */
async function settle() {
  await vi.advanceTimersByTimeAsync(3500);
  await queue;
}
const sites = () => Object.keys((fake.local.data.sites as Items | undefined) ?? {}).sort();
const state = () => fake.local.data.syncState as { enabled: boolean; error?: string };
const accountHash = () => (fake.sync.data['velum:meta'] as { hash: string }).hash;
const pause = (host: string) => updateSite(host, { enabled: false });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  fake.local.data = {};
  fake.sync.data = {};
  await startBackground();
});

describe('sync', () => {
  it('keeps a local change whose push failed, and pushes it at the next start', async () => {
    await pause('old.example');
    await send({ type: 'sync:enable', start: 'push' });
    const before = accountHash();

    fake.sync.failNext = true;
    await pause('new.example');
    await settle();
    expect(state().error).toContain('over quota');
    expect(accountHash()).toBe(before);

    await startBackground();
    expect(sites()).toEqual(['new.example', 'old.example']);
    expect(accountHash()).not.toBe(before);
    expect(state().error).toBeUndefined();
  });

  it('recognises its own push when the background stopped before recording it', async () => {
    await pause('old.example');
    await send({ type: 'sync:enable', start: 'push' });
    const { localHash, remoteHash } = fake.local.data.syncState as { localHash: string; remoteHash: string };
    fake.local.data.syncState = { enabled: true, localHash: 'older', remoteHash: 'older', pending: { local: localHash, remote: remoteHash } };
    // Changed after that push, before the restart.
    await pause('new.example');
    await startBackground();
    expect(sites()).toEqual(['new.example', 'old.example']);
  });

  /** Puts another browser's data in the account, without its first chunk; returns that chunk. */
  async function partialAccount(): Promise<unknown> {
    await pause('theirs.example');
    await send({ type: 'sync:enable', start: 'push' });
    const chunk = fake.sync.data['velum:0'];
    delete fake.sync.data['velum:0'];
    fake.local.data = {};
    await startBackground();
    await pause('ours.example');
    return chunk;
  }

  it('waits for the rest of the account’s data instead of overwriting it', async () => {
    const chunk = await partialAccount();
    const theirs = accountHash();
    expect(await send({ type: 'sync:enable', start: 'pull' })).toEqual({ ok: true });
    expect(accountHash()).toBe(theirs);

    // Neither a local change, “Sync now” nor a restart may replace it meanwhile.
    await pause('later.example');
    await settle();
    await send({ type: 'sync:now' });
    await startBackground();
    expect(accountHash()).toBe(theirs);

    await fake.sync.set({ 'velum:0': chunk });
    await queue;
    expect(sites()).toEqual(['theirs.example']);
  });

  it('replaces data that never became complete', async () => {
    await partialAccount();
    const theirs = accountHash();
    await send({ type: 'sync:enable', start: 'pull' });
    vi.setSystemTime(Date.now() + SYNC_ARRIVAL_MS);
    await startBackground();
    expect(accountHash()).not.toBe(theirs);
    expect(sites()).toEqual(['ours.example']);
  });

  it('pushing this browser’s settings replaces the account’s at once', async () => {
    await partialAccount();
    const theirs = accountHash();
    await send({ type: 'sync:enable', start: 'push' });
    expect(accountHash()).not.toBe(theirs);
  });
});
