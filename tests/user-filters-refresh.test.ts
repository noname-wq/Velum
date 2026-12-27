import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { refreshUserFilters } from '@/src/engine/user-filters';
import { USER_FORMAT, USER_SYNTAX, type CompileJob, type CompileMessage } from '@/src/engine/user-filters-core';

vi.mock('@/src/storage/managed', async () => {
  const { EMPTY_POLICY } = await import('@/src/storage/managed-core');
  return { getPolicy: async () => EMPTY_POLICY };
});
vi.mock('@/src/platform/ext', async (original) => ({
  ...(await original<typeof import('@/src/platform/ext')>()),
  isExtension: true,
  kv: {
    get: async (key: string, fallback: unknown) => (await fakeBrowser.storage.local.get(key))[key] ?? fallback,
    set: (key: string, value: unknown) => fakeBrowser.storage.local.set({ [key]: value }),
  },
}));

const sub = (id: string) => ({ id, url: `https://lists.example/${id}.txt`, title: id, enabled: true, addedAt: 1 });
const subscribe = (...ids: string[]) => fakeBrowser.storage.local.set({ userFilters: { enabled: true, text: '', subscriptions: ids.map(sub) } });

const offscreen = { createDocument: vi.fn(async () => {}), closeDocument: vi.fn(async () => {}) };
const compile = vi.fn<(jobs: CompileJob[]) => Promise<void>>();

beforeEach(() => {
  fakeBrowser.reset();
  vi.clearAllMocks();
  compile.mockResolvedValue();
  vi.stubGlobal('chrome', { offscreen });
  Object.assign(fakeBrowser.runtime, {
    getContexts: async () => [],
    sendMessage: async ({ jobs }: CompileMessage) => {
      await compile(jobs);
      return { results: jobs.map((j) => ({ id: j.id, data: { format: USER_FORMAT, network: [] } })) };
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

const compiled = () => compile.mock.calls.map(([jobs]) => jobs.map((j) => j.id));

it('opens the hidden page only when something is stale, and closes it', async () => {
  await refreshUserFilters();
  expect(offscreen.createDocument).not.toHaveBeenCalled();
  await subscribe('a');
  await refreshUserFilters();
  await refreshUserFilters();
  expect(compiled()).toEqual([['a']]);
  expect(offscreen.closeDocument).toHaveBeenCalledTimes(1);
});

it('compiles a list added while others are being compiled', async () => {
  await subscribe('a');
  compile.mockImplementationOnce(async () => {
    await subscribe('a', 'b');
    void refreshUserFilters();
  });
  await refreshUserFilters();
  expect(compiled()).toEqual([['a'], ['b']]);
});

it('closes the page and can run again when compiling fails', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await subscribe('a');
  compile.mockRejectedValueOnce(new Error('gone'));
  await refreshUserFilters();
  expect(offscreen.closeDocument).toHaveBeenCalledTimes(1);
  await refreshUserFilters();
  expect(compiled()).toEqual([['a'], ['a']]);
});

it('compiles My filters again after syntax was added that they may use', async () => {
  // `html` as well: build flags are strings here, so the Firefox check applies.
  const data = { format: USER_FORMAT, network: [], popups: [], html: {} };
  const store = (syntax?: number) => fakeBrowser.storage.local.set({ 'userFilterData:mine': { data: { ...data, syntax } } });
  await fakeBrowser.storage.local.set({ userFilters: { enabled: true, text: '||ads.example^$from=site.example', subscriptions: [] } });
  await store(USER_SYNTAX);
  await refreshUserFilters();
  expect(compiled()).toEqual([]);
  await store();
  await refreshUserFilters();
  expect(compiled()).toEqual([['mine']]);
});
