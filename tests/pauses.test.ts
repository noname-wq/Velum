import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { endPauses, PAUSE_ALARM } from '@/src/engine/pauses';
import { effectiveSites, EMPTY_POLICY } from '@/src/storage/managed-core';
import { activePauses, getPauses, newPause, nextEnd, withPauses, type Pauses } from '@/src/storage/pauses';
import { getSites, getStoredSites, pausedHosts, pauseSite, updateSite } from '@/src/storage/settings';

vi.mock('@/src/platform/ext', async (original) => ({
  ...(await original<typeof import('@/src/platform/ext')>()),
  isExtension: true,
  kv: {
    get: async (key: string, fallback: unknown) => (await fakeBrowser.storage.local.get(key))[key] ?? fallback,
    set: (key: string, value: unknown) => fakeBrowser.storage.local.set({ [key]: value }),
  },
}));
vi.mock('@/src/storage/managed', async () => {
  const { EMPTY_POLICY } = await import('@/src/storage/managed-core');
  return { getPolicy: async () => EMPTY_POLICY };
});

const T0 = 1_800_000_000_000;
const MIN = 60_000;

beforeEach(() => {
  fakeBrowser.reset();
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
});

describe('model', () => {
  it('ends timed pauses on time and the others with their tab', () => {
    const pauses: Pauses = { 'a.com': newPause('10min', 1, T0), 'b.com': newPause('hour', 1, T0), 'c.com': newPause('tab', 7, T0) };
    expect(Object.keys(activePauses(pauses, T0 + 10 * MIN - 1))).toEqual(['a.com', 'b.com', 'c.com']);
    expect(Object.keys(activePauses(pauses, T0 + 10 * MIN))).toEqual(['b.com', 'c.com']);
    expect(Object.keys(activePauses(pauses, T0 + 60 * MIN, new Set([1])))).toEqual([]);
    expect(nextEnd(pauses)).toBe(T0 + 10 * MIN);
    expect(nextEnd({ 'c.com': pauses['c.com']! })).toBeNull();
  });

  it('keeps the rest of the site’s settings', () => {
    const sites = { 'a.com': { enabled: true, profile: 'strict' as const }, 'b.com': { enabled: true, hide: ['.x'] } };
    expect(withPauses(sites, { 'a.com': newPause('tab', 1), 'new.com': newPause('tab', 1) })).toEqual({
      'a.com': { enabled: false, profile: 'strict' },
      'b.com': { enabled: true, hide: ['.x'] },
      'new.com': { enabled: false },
    });
  });
});

it('gives way to a policy that does not allow pausing', () => {
  const sites = withPauses({}, { 'a.com': newPause('hour', 1) });
  expect(pausedHosts(effectiveSites(sites, { ...EMPTY_POLICY, allowPause: false }))).toEqual([]);
});

describe('pausing', () => {
  it('pauses for a while without touching what is synced and backed up', async () => {
    await pauseSite('a.com', '10min', 1);
    expect(pausedHosts(await getSites())).toEqual(['a.com']);
    expect(await getStoredSites()).toEqual({});
    vi.setSystemTime(T0 + 10 * MIN);
    expect(pausedHosts(await getSites())).toEqual([]);
  });

  it('switches between lasting and temporary pauses, and resuming ends both', async () => {
    await updateSite('a.com', { enabled: false, profile: 'strict' });
    await pauseSite('a.com', 'hour', 1);
    expect(await getStoredSites()).toEqual({ 'a.com': { enabled: true, profile: 'strict' } });
    expect((await getSites())['a.com']).toEqual({ enabled: false, profile: 'strict' });
    await updateSite('a.com', { enabled: false });
    expect(await getPauses()).toEqual({});
    await pauseSite('a.com', 'tab', 1);
    await updateSite('a.com', { enabled: true });
    expect(pausedHosts(await getSites())).toEqual([]);
  });

  it('is not ended by other changes to the site', async () => {
    await pauseSite('a.com', 'hour', 1);
    await updateSite('a.com', { profile: 'relaxed' });
    expect((await getSites())['a.com']).toEqual({ enabled: false, profile: 'relaxed' });
  });
});

describe('background', () => {
  it('drops finished pauses and plans the next end', async () => {
    let open = [{ id: 1 }];
    vi.spyOn(fakeBrowser.tabs, 'query').mockImplementation(async () => open as never);
    await pauseSite('a.com', '10min', 1);
    await pauseSite('b.com', 'hour', 1);
    await pauseSite('c.com', 'tab', 1);
    await pauseSite('d.com', 'tab', 999);
    await endPauses();
    expect(Object.keys(await getPauses())).toEqual(['a.com', 'b.com', 'c.com']);
    expect((await fakeBrowser.alarms.get(PAUSE_ALARM))?.scheduledTime).toBe(T0 + 10 * MIN);
    vi.setSystemTime(T0 + 10 * MIN);
    await endPauses();
    expect((await fakeBrowser.alarms.get(PAUSE_ALARM))?.scheduledTime).toBe(T0 + 60 * MIN);
    open = [];
    vi.setSystemTime(T0 + 60 * MIN);
    await endPauses();
    expect((await fakeBrowser.storage.session.get('pauses')).pauses).toEqual({});
    expect(await fakeBrowser.alarms.get(PAUSE_ALARM)).toBeUndefined();
  });
});
