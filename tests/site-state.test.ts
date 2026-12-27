import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { excludePatterns, hostCandidates, inScope } from '@/src/engine/host-patterns';
import { effectiveSites, EMPTY_POLICY, siteLocked, type Policy } from '@/src/storage/managed-core';
import { getPauses, newPause, savePauses } from '@/src/storage/pauses';
import {
  getSites,
  getStoredSites,
  noCosmeticHosts,
  pausedHosts,
  pauseSite,
  resumeSite,
  setSiteAutoReject,
  setSiteProfile,
  updateSite,
  userHidingFor,
  withoutHosts,
  type SiteSettings,
} from '@/src/storage/settings';
import { siteState } from '@/src/storage/site-state';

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

type Sites = Record<string, SiteSettings>;
const PAGE = 'news.example.com';
const state = async (host = PAGE) => siteState(await getSites(), 'balanced', host);

beforeEach(() => fakeBrowser.reset());

describe('state of a page', () => {
  it('is protected at the default level without settings', () => {
    expect(siteState({}, 'strict', PAGE)).toEqual({ enabled: true, profile: 'strict', autoReject: true });
    // A name that only ends the same is another site.
    expect(siteState({ 'ample.com': { enabled: false } }, 'balanced', 'example.com').enabled).toBe(true);
  });

  it('comes from the parent domain, as the rules do', () => {
    const sites: Sites = { 'example.com': { enabled: false, profile: 'lockdown', autoReject: false } };
    expect(siteState(sites, 'balanced', PAGE)).toEqual({
      enabled: false,
      pausedAt: 'example.com',
      profile: 'lockdown',
      profileAt: 'example.com',
      autoReject: false,
      autoRejectOffAt: 'example.com',
    });
    // What the popup says matches where hiding runs.
    expect(inScope(PAGE, withoutHosts({ all: true, hosts: [] }, noCosmeticHosts(sites)))).toBe(false);
  });

  it('shows the stricter level where a site and its parent both have one, since both apply', () => {
    const sites: Sites = { 'example.com': { enabled: true, profile: 'lockdown' }, [PAGE]: { enabled: true, profile: 'strict' } };
    expect(siteState(sites, 'balanced', PAGE)).toMatchObject({ profile: 'lockdown', profileAt: 'example.com' });
  });
});

describe('changing a page’s site', () => {
  it('resumes the parent domain a page is paused through', async () => {
    await updateSite('example.com', { enabled: false, profile: 'strict' });
    await savePauses({ [PAGE]: newPause('hour', 1), 'other.org': newPause('hour', 1) });
    await resumeSite(PAGE);
    expect(await state()).toMatchObject({ enabled: true, profile: 'strict' });
    // Its other settings and other sites' pauses stay.
    expect(await getStoredSites()).toEqual({ 'example.com': { enabled: true, profile: 'strict' } });
    expect(Object.keys(await getPauses())).toEqual(['other.org']);
  });

  it('changes a pause where it is set', async () => {
    await pauseSite('example.com', 'always', 1);
    await pauseSite(PAGE, 'hour', 1);
    expect(await getStoredSites()).toEqual({});
    expect(await getPauses()).toMatchObject({ 'example.com': { kind: 'hour' } });
    await pauseSite(PAGE, 'always', 1);
    expect(await getStoredSites()).toEqual({ 'example.com': { enabled: false } });
    expect(await getPauses()).toEqual({});
  });

  it('pauses only the page’s own host otherwise', async () => {
    await pauseSite(PAGE, 'always', 1);
    expect(pausedHosts(await getSites())).toEqual([PAGE]);
    expect((await state('example.com')).enabled).toBe(true);
  });

  it('sets the level where the page has it from, so the choice takes effect', async () => {
    await updateSite('example.com', { profile: 'lockdown' });
    await updateSite(PAGE, { profile: 'strict', hide: ['.x'] });
    await setSiteProfile(PAGE, 'relaxed');
    expect(await state()).toMatchObject({ profile: 'relaxed', profileAt: 'example.com' });
    expect(await getStoredSites()).toEqual({ 'example.com': { enabled: true, profile: 'relaxed' }, [PAGE]: { enabled: true, hide: ['.x'] } });
    await setSiteProfile(PAGE, undefined);
    expect(await state()).toEqual({ enabled: true, profile: 'balanced', autoReject: true });
  });

  it('switches cookie rejection back on wherever it was off', async () => {
    await setSiteAutoReject('example.com', false);
    await setSiteAutoReject(PAGE, false);
    expect((await state()).autoRejectOffAt).toBe('example.com');
    await setSiteAutoReject(PAGE, true);
    expect(await getStoredSites()).toEqual({});
  });
});

it('hides nothing of the user’s where a parent domain is paused', () => {
  const sites: Sites = { [PAGE]: { enabled: true, hide: ['.x'] } };
  expect(userHidingFor(sites, PAGE)).toEqual(['.x']);
  expect(userHidingFor({ ...sites, 'example.com': { enabled: false } }, PAGE)).toEqual([]);
  // Picked elements stay on the exact host.
  expect(userHidingFor(sites, `a.${PAGE}`)).toEqual([]);
});

describe('policies', () => {
  const policy: Policy = { ...EMPTY_POLICY, sites: { 'example.com': { enabled: true, profile: 'strict', cosmetics: true } } };

  it('hold on the subdomains of a site', () => {
    const stored: Sites = {
      [PAGE]: { enabled: false, profile: 'relaxed', cosmetics: false, scriptlets: false, hide: ['.x'] },
      'other.org': { enabled: false },
    };
    const sites = effectiveSites(stored, policy);
    expect(sites[PAGE]).toEqual({ enabled: true, scriptlets: false, hide: ['.x'] });
    expect(sites['other.org']).toEqual({ enabled: false });
    expect(siteState(sites, 'balanced', PAGE)).toMatchObject({ enabled: true, profile: 'strict' });
    expect(siteLocked(policy, PAGE, 'profile')).toBe(true);
    expect(siteLocked(policy, PAGE, 'scriptlets')).toBe(false);
    expect(siteLocked(policy, 'com', 'profile')).toBe(false);
  });

  it('leave the policy’s own entry for a subdomain in place', () => {
    const own: Policy = { ...policy, sites: { ...policy.sites, [PAGE]: { enabled: false } } };
    expect(effectiveSites({}, own)[PAGE]).toEqual({ enabled: false });
  });
});

it('covers hosts without a dot', () => {
  expect(hostCandidates('localhost')).toEqual(['localhost']);
  expect(hostCandidates('app.localhost')).toContain('localhost');
  expect(inScope('localhost', { all: true, hosts: ['localhost'] })).toBe(false);
  expect(inScope('[::1]', { all: false, hosts: ['[::1]'] })).toBe(true);
  expect(excludePatterns(['localhost'])).toEqual(['*://localhost/*', '*://*.localhost/*']);
  // Entities are unaffected: `localhost` is no `name.*`.
  expect(hostCandidates('www.example.com')).toEqual(['www.example.com', 'example.com', 'www.example.*', 'www.*', 'example.*']);
});
