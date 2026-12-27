import { describe, expect, it } from 'vitest';
import { planUblockImport, readUblockBackup } from '@/src/storage/ublock-import-core';
import { validateSnapshot, type Snapshot } from '@/src/storage/backup-core';
import { MAX_SUBSCRIPTIONS } from '@/src/engine/user-filters-core';
import { CATALOG } from '@/src/lists/catalog';
import { DEFAULT_SETTINGS } from '@/src/storage/settings';

/** A backup as uBlock Origin 1.6x writes it. */
const file = (patch: Record<string, unknown> = {}) =>
  JSON.stringify({
    timeStamp: 1_790_000_000_000,
    version: '1.68.0',
    userSettings: { importedLists: ['https://lists.example/a.txt', 'https://lists.example/off.txt'], externalLists: 'https://lists.example/a.txt\nhttps://lists.example/off.txt' },
    selectedFilterLists: ['user-filters', 'ublock-filters', 'easylist', 'UKR-0', 'POL-0', 'https://lists.example/a.txt'],
    hiddenSettings: {},
    whitelist: ['chrome-extension-scheme', 'moz-extension-scheme', 'shop.example', 'https://news.example/*', 'https://news.example/one-page', '/^https:\\/\\/x/', '# note'],
    dynamicFilteringString: 'behind-the-scene * * noop\n* * 3p-frame block',
    urlFilteringString: '',
    hostnameSwitchesString: 'no-large-media: behind-the-scene false\nno-csp-reports: * true\nno-scripting: a.example true',
    userFilters: '! my notes\n||ads.example^\nexample.com##.ad',
    ...patch,
  });

const empty = (patch: Partial<Snapshot> = {}) => validateSnapshot({ settings: { ...DEFAULT_SETTINGS }, ...patch });
let n = 0;
const options = { now: Date.UTC(2026, 11, 25), newId: () => `id${n++}`, subscribed: new Set<string>() };
const plan = (text: string, current = empty(), o = options) => planUblockImport(readUblockBackup(text), current, o);

describe('reading a uBlock Origin backup', () => {
  it('takes filters, lists, addresses and trusted sites', () => {
    expect(readUblockBackup(file())).toEqual({
      filters: '! my notes\n||ads.example^\nexample.com##.ad',
      filtersOn: true,
      filtersTrusted: false,
      lists: ['ubo-filters', 'easylist', 'adguard-ukrainian'],
      unknownLists: ['POL-0'],
      subscriptions: [
        { url: 'https://lists.example/a.txt', enabled: true },
        { url: 'https://lists.example/off.txt', enabled: false },
      ],
      badAddresses: 0,
      trustedSites: ['shop.example', 'news.example'],
      trustedPatterns: ['https://news.example/one-page', '/^https:\\/\\/x/'],
      rules: 2,
    });
  });

  it('reads the older format', () => {
    const b = readUblockBackup(
      file({ whitelist: undefined, netWhitelist: 'about-scheme\nbehind-the-scene\nold.example', userSettings: { externalLists: '! mine\nhttps://lists.example/old.txt' }, selectedFilterLists: undefined, filterLists: {}, userFilters: ['||a.example^', '||b.example^'] }),
    );
    expect(b.trustedSites).toEqual(['old.example']);
    expect(b.subscriptions).toEqual([{ url: 'https://lists.example/old.txt', enabled: true }]);
    expect(b.filters).toBe('||a.example^\n||b.example^');
    expect(b.filtersOn).toBe(true);
  });

  it('pauses only hosts that are trusted as a whole', () => {
    const b = readUblockBackup(file({ whitelist: ['*://all.example/*', 'https://home.example/', 'https://dir.example/x/*', 'https://port.example:8080/*', 'пошта.укр', '*', '*/*', '[::1]'] }));
    expect(b.trustedSites).toEqual(['all.example', 'xn--80a1acn3a.xn--j1amh', '[::1]']);
    expect(b.trustedPatterns).toEqual(['https://home.example/', 'https://dir.example/x/*', 'https://port.example:8080/*', '*', '*/*']);
  });

  it('joins filters split over lines', () => {
    expect(readUblockBackup(file({ userFilters: 'example.com##.a, \\\n    .b\r\n||x.example^' })).filters).toBe('example.com##.a,.b\n||x.example^');
  });

  it('refuses unusable addresses and switches on lists Velum has', () => {
    const easylist = CATALOG.find((l) => l.id === 'easylist')!.url;
    const b = readUblockBackup(file({ userSettings: { importedLists: ['file:///etc/passwd', 'https://u:p@lists.example/', easylist] }, selectedFilterLists: [easylist, '__proto__', 'constructor'] }));
    expect(b.badAddresses).toBe(2);
    expect(b.subscriptions).toEqual([]);
    expect(b.lists).toEqual(['easylist']);
    expect(b.unknownLists).toEqual(['__proto__', 'constructor']);
  });

  it.each([['not JSON', 'x'], ['a Velum backup', '{"format":"velum-backup","version":1}'], ['no settings', '{"whitelist":[],"selectedFilterLists":[]}'], ['an array', '[]'], ['null', 'null']])(
    'refuses %s',
    (_, text) => expect(() => readUblockBackup(text)).toThrow(),
  );
});

describe('planning the import', () => {
  it('adds to what is there and changes nothing else', () => {
    const current = empty({
      sites: { 'shop.example': { enabled: true, profile: 'strict' }, 'kept.example': { enabled: false } },
      lists: { easylist: false, 'adguard-german': true },
      userFilters: { enabled: true, text: '||mine.example^\n||ads.example^\n', subscriptions: [{ id: 'one', url: 'https://lists.example/mine.txt', title: 'Mine', enabled: true, addedAt: 1 }] },
    });
    const p = plan(file(), current);
    expect(p.snapshot.settings).toEqual(current.settings);
    expect(p.snapshot.sites).toEqual({ 'shop.example': { enabled: false, profile: 'strict' }, 'kept.example': { enabled: false }, 'news.example': { enabled: false } });
    expect(p.lists).toEqual(['easylist', 'adguard-ukrainian']);
    expect(p.snapshot.lists).toEqual({ 'adguard-german': true, 'adguard-ukrainian': true });
    expect(p.snapshot.userFilters.text).toBe('||mine.example^\n||ads.example^\n\n! Imported from uBlock Origin, 2026-12-25\n! my notes\nexample.com##.ad\n');
    expect(p.filters).toBe(1);
    expect(p.snapshot.userFilters.subscriptions.map((s) => [s.title, s.enabled])).toEqual([['Mine', true], ['lists.example – a.txt', true], ['lists.example – off.txt', false]]);
  });

  it('adds nothing the second time', () => {
    const text = file({ userSettings: { importedLists: ['https://lists.example/a.txt'] }, userFilters: '! note\n!#if env_firefox\n||a.example^\n!#endif\nexample.com##+js(trusted-set-cookie, a, b)' });
    const first = plan(text);
    const second = plan(text, first.snapshot);
    expect(second.snapshot).toEqual(first.snapshot);
    expect(second).toMatchObject({ filters: 0, filtersOff: 0, lists: [], subscriptions: [], sites: [] });
  });

  it('keeps filters off that uBlock Origin did not apply', () => {
    const js = 'example.com##+js(trusted-set-cookie, a, b)';
    const own = { userFilters: `||a.example^\n${js}` };
    expect(plan(file(own))).toMatchObject({ filters: 1, filtersOff: 1 });
    expect(plan(file(own)).snapshot.userFilters.text).toContain(`\n||a.example^\n! ${js}\n`);
    expect(plan(file({ ...own, userSettings: { userFiltersTrusted: true } }))).toMatchObject({ filters: 2, filtersOff: 0 });
    const off = plan(file({ ...own, selectedFilterLists: ['easylist'] }));
    expect(off).toMatchObject({ filters: 0, filtersOff: 2 });
    expect(off.snapshot.userFilters.text).toContain('\n! ||a.example^\n');
  });

  it('stays within the number of subscriptions and skips known addresses', () => {
    const importedLists = Array.from({ length: MAX_SUBSCRIPTIONS + 3 }, (_, i) => `https://lists.example/${i}.txt`);
    const p = plan(file({ userSettings: { importedLists } }), empty(), { ...options, subscribed: new Set([importedLists[0]!]) });
    expect(p.subscriptions).toHaveLength(MAX_SUBSCRIPTIONS);
    expect(p.subscriptions[0]!.url).toBe(importedLists[1]);
    // `a.txt` of the selected lists is one more address.
    expect(p.subscriptionsOver).toBe(3);
  });

  it('refuses filters larger than My filters may be', () => {
    expect(() => plan(file({ userFilters: `||${'a'.repeat(1024 * 1024)}.example^` }))).toThrow();
  });

  it('maps only to lists Velum has', () => {
    const ids = new Set(CATALOG.map((l) => l.id));
    const keys = ['ublock-filters', 'ublock-badware', 'ublock-quick-fixes', 'ublock-unbreak', 'ublock-privacy', 'easyprivacy', 'plowe-0', 'urlhaus-1', 'curben-phishing', 'adguard-cookies', 'adguard-popup-overlays', 'adguard-mobile-app-banners', 'adguard-widgets', 'CHN-0', 'DEU-0', 'FRA-0', 'JPN-1', 'NLD-0', 'spa-1', 'TUR-0'];
    const { lists, unknownLists } = readUblockBackup(file({ selectedFilterLists: keys }));
    expect(unknownLists).toEqual([]);
    expect(lists).toHaveLength(keys.length);
    expect(lists.every((id) => ids.has(id))).toBe(true);
  });
});
