import { describe, expect, it } from 'vitest';
import schema from '../public/managed-schema.json';
import {
  EMPTY_POLICY,
  effectiveLists,
  effectiveSettings,
  effectiveSites,
  effectiveUserFilters,
  isManaged,
  listLocked,
  managedSubscriptionId,
  MANAGED_SETTINGS,
  MANAGED_SITE_FIELDS,
  MAX_MANAGED_SITES,
  settingLocked,
  siteLocked,
  validatePolicy,
  type Policy,
} from '../src/storage/managed-core';
import { DEFAULT_SETTINGS, type SiteSettings } from '../src/storage/settings';
import { DEFAULT_USER_FILTERS, type UserFilterSettings } from '../src/engine/user-filters-core';
import { validateSnapshot } from '../src/storage/backup-core';

const policy = (raw: unknown): Policy => validatePolicy(raw).policy;

describe('validatePolicy', () => {
  it('reads nothing from an empty or missing policy', () => {
    for (const raw of [undefined, null, {}]) {
      expect(validatePolicy(raw)).toEqual({ policy: EMPTY_POLICY, problems: [] });
      expect(isManaged(policy(raw))).toBe(false);
    }
    expect(validatePolicy('x').problems).toEqual(['(policy)']);
    expect(validatePolicy([]).problems).toEqual(['(policy)']);
  });

  it('takes a full policy as written', () => {
    const raw = {
      settings: { defaultProfile: 'strict', gpc: true, filterUpdates: false },
      lists: { easylist: true, 'peter-lowe': false },
      sites: { 'intranet.example.com': { enabled: false }, 'news.example': { profile: 'lockdown', cosmetics: true, autoReject: false } },
      allowPause: false,
      allowCustomFilters: false,
      allowSync: false,
      subscriptions: ['https://lists.example.org/corp.txt#x', 'https://lists.example.org/corp.txt'],
    };
    const { policy: p, problems } = validatePolicy(raw);
    expect(problems).toEqual([]);
    expect(p).toEqual({
      settings: { defaultProfile: 'strict', gpc: true, filterUpdates: false },
      lists: { easylist: true, 'peter-lowe': false },
      sites: raw.sites,
      allowPause: false,
      allowCustomFilters: false,
      allowSync: false,
      // Normalised (no fragment) and without duplicates.
      subscriptions: ['https://lists.example.org/corp.txt'],
      levelAllow: [],
    });
    expect(isManaged(p)).toBe(true);
  });

  it('ignores invalid entries one by one and names them', () => {
    const { policy: p, problems } = validatePolicy({
      settings: { defaultProfile: 'maximum', gpc: 'yes', theme: 'dark', cleanLinks: false },
      lists: { easylist: 1, 'no-such-list': true, easyprivacy: true },
      sites: {
        'Bad Host': { enabled: false },
        'a.example': { enabled: 'no' },
        'b.example': { profile: 'strict', allow: ['x.example'] },
        'c.example': {},
        'd.example': { scriptlets: false },
      },
      allowPause: 'false',
      allowSync: true,
      subscriptions: ['ftp://x.example/list.txt', 42, 'https://user:pw@x.example/l.txt', 'http://ok.example/l.txt'],
      futureKey: 1,
    });
    expect(p.settings).toEqual({ cleanLinks: false });
    expect(p.lists).toEqual({ easyprivacy: true });
    expect(p.sites).toEqual({ 'd.example': { scriptlets: false } });
    expect(p.allowPause).toBe(true);
    expect(p.subscriptions).toEqual(['http://ok.example/l.txt']);
    expect(problems).toEqual([
      'futureKey',
      'settings.defaultProfile',
      'settings.gpc',
      'settings.theme',
      'lists.easylist',
      'lists.no-such-list',
      'sites.Bad Host',
      'sites.a.example',
      'sites.b.example',
      'sites.c.example',
      'allowPause',
      'subscriptions[0]',
      'subscriptions[1]',
      'subscriptions[2]',
    ]);
  });

  it('ignores whole sections of the wrong shape or size', () => {
    const many = Object.fromEntries(Array.from({ length: MAX_MANAGED_SITES + 1 }, (_, i) => [`s${i}.example`, { enabled: false }]));
    const { policy: p, problems } = validatePolicy({
      settings: [],
      lists: 'easylist',
      sites: many,
      subscriptions: Array.from({ length: 21 }, (_, i) => `https://x.example/${i}.txt`),
    });
    expect(p).toEqual(EMPTY_POLICY);
    expect(problems).toEqual(['settings', 'lists', 'sites', 'subscriptions']);
  });

  it('cuts long names in problems', () => {
    const { problems } = validatePolicy({ lists: { ['x'.repeat(500)]: true } });
    expect(problems[0]!.length).toBeLessThan(90);
  });
});

describe('locks', () => {
  const p = policy({ settings: { gpc: false }, lists: { easylist: false }, sites: { 'a.example': { profile: 'strict' } } });

  it('locks what the policy sets, and nothing else', () => {
    expect(settingLocked(p, 'gpc')).toBe(true);
    expect(settingLocked(p, 'cleanLinks')).toBe(false);
    expect(listLocked(p, 'easylist')).toBe(true);
    expect(listLocked(p, 'easyprivacy')).toBe(false);
    expect(siteLocked(p, 'a.example', 'profile')).toBe(true);
    expect(siteLocked(p, 'a.example', 'enabled')).toBe(false);
    expect(siteLocked(p, 'b.example', 'profile')).toBe(false);
  });

  it('locks pausing everywhere without allowPause', () => {
    const q = policy({ allowPause: false });
    expect(siteLocked(q, 'any.example', 'enabled')).toBe(true);
    expect(siteLocked(q, 'any.example', 'profile')).toBe(false);
  });
});

describe('merge', () => {
  it('lays managed settings over the user’s and leaves the rest', () => {
    const stored = { ...DEFAULT_SETTINGS, gpc: false, theme: 'dark' as const, defaultProfile: 'relaxed' as const };
    const p = policy({ settings: { defaultProfile: 'strict', gpc: true } });
    expect(effectiveSettings(stored, p)).toEqual({ ...stored, defaultProfile: 'strict', gpc: true });
    // The user's copy is untouched, so removing the policy restores it.
    expect(stored.defaultProfile).toBe('relaxed');
    expect(effectiveSettings(stored, EMPTY_POLICY)).toEqual(stored);
  });

  it('lays managed list switches over the user’s', () => {
    expect(effectiveLists({ easylist: false, 'peter-lowe': true }, policy({ lists: { easylist: true } }))).toEqual({
      easylist: true,
      'peter-lowe': true,
    });
  });

  it('sets managed site fields and keeps the user’s others', () => {
    const stored: Record<string, SiteSettings> = {
      'a.example': { enabled: true, profile: 'relaxed', hide: ['.ad'], cosmetics: false },
      'b.example': { enabled: false },
    };
    const p = policy({ sites: { 'a.example': { profile: 'strict', cosmetics: true }, 'c.example': { enabled: false, scriptlets: false } } });
    expect(effectiveSites(stored, p)).toEqual({
      'a.example': { enabled: true, profile: 'strict', hide: ['.ad'] },
      'b.example': { enabled: false },
      'c.example': { enabled: false, scriptlets: false },
    });
    expect(stored['a.example']!.profile).toBe('relaxed');
    expect(effectiveSites(stored, EMPTY_POLICY)).toBe(stored);
  });

  it('ignores the user’s pauses without allowPause, but not the policy’s', () => {
    const stored: Record<string, SiteSettings> = { 'a.example': { enabled: false, hide: ['.x'] } };
    const p = policy({ allowPause: false, sites: { 'intranet.example': { enabled: false } } });
    expect(effectiveSites(stored, p)).toEqual({
      'a.example': { enabled: true, hide: ['.x'] },
      'intranet.example': { enabled: false },
    });
  });

  it('adds managed subscriptions first, always on, with stable ids', () => {
    const stored: UserFilterSettings = {
      enabled: true,
      text: '||ads.example^',
      subscriptions: [
        { id: 'abc', url: 'https://lists.example.org/corp.txt', title: 'Corp', enabled: false, addedAt: 1 },
        { id: 'def', url: 'https://other.example/l.txt', title: 'Other', enabled: true, addedAt: 2 },
      ],
    };
    const p = policy({ subscriptions: ['https://lists.example.org/corp.txt'] });
    const out = effectiveUserFilters(stored, p);
    const id = managedSubscriptionId('https://lists.example.org/corp.txt');
    expect(id).toMatch(/^m[a-z0-9]{1,15}$/);
    expect(id).toBe(managedSubscriptionId('https://lists.example.org/corp.txt'));
    expect(id).not.toBe(managedSubscriptionId('https://lists.example.org/corp2.txt'));
    expect(out.text).toBe(stored.text);
    expect(out.enabled).toBe(true);
    expect(out.subscriptions).toEqual([
      { id, url: 'https://lists.example.org/corp.txt', title: 'lists.example.org', enabled: true, addedAt: 0, managed: true },
      stored.subscriptions[1],
    ]);
    expect(effectiveUserFilters(stored, EMPTY_POLICY)).toBe(stored);
  });

  it('turns the user’s own filters off without allowCustomFilters', () => {
    const stored: UserFilterSettings = {
      ...DEFAULT_USER_FILTERS,
      text: 'x',
      subscriptions: [{ id: 'abc', url: 'https://a.example/l.txt', title: 'A', enabled: true, addedAt: 1 }],
    };
    const out = effectiveUserFilters(stored, policy({ allowCustomFilters: false }));
    expect(out).toEqual({ enabled: false, text: 'x', subscriptions: [] });
  });

  it('never lets managed subscriptions into a snapshot', () => {
    const merged = effectiveUserFilters(DEFAULT_USER_FILTERS, policy({ subscriptions: ['https://a.example/l.txt'] }));
    // A snapshot validator would keep it as an ordinary subscription: readSnapshot must use stored values.
    const snap = validateSnapshot({ settings: DEFAULT_SETTINGS, userFilters: merged });
    expect(snap.userFilters.subscriptions[0]).not.toHaveProperty('managed');
  });
});

describe('managed-schema.json', () => {
  it('describes what the validator reads', () => {
    expect(Object.keys(schema.properties).sort()).toEqual(
      ['allowCustomFilters', 'allowPause', 'allowSync', 'levelAllow', 'lists', 'settings', 'sites', 'subscriptions'].sort(),
    );
    expect(Object.keys(schema.properties.settings.properties).sort()).toEqual([...MANAGED_SETTINGS].sort());
    expect(Object.keys(schema.properties.sites.additionalProperties.properties).sort()).toEqual([...MANAGED_SITE_FIELDS, 'levelAllow'].sort());
    expect(schema.properties.settings.properties.defaultProfile.enum).toEqual(['relaxed', 'balanced', 'strict', 'lockdown']);
  });
});
