import { beforeEach, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { syncOnStart } from '@/src/engine/start';

beforeEach(() => fakeBrowser.reset());

it('syncs once per start of the extension, not each time the background wakes', async () => {
  const sync = vi.fn(async () => {});
  await syncOnStart(sync);
  await syncOnStart(sync);
  expect(sync).toHaveBeenCalledTimes(1);
  // Switched off and on again: the browser clears `storage.session`.
  await fakeBrowser.storage.session.clear();
  await syncOnStart(sync);
  expect(sync).toHaveBeenCalledTimes(2);
});

it('tries again after a sync that failed', async () => {
  const sync = vi.fn(async () => {});
  await expect(syncOnStart(() => Promise.reject(new Error('no')))).rejects.toThrow('no');
  await syncOnStart(sync);
  expect(sync).toHaveBeenCalledTimes(1);
});
