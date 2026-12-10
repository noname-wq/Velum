import { describe, expect, it } from 'vitest';
import {
  BackupPasswordError,
  canonicalJson,
  createBackup,
  decodeFromSync,
  encodeForSync,
  isHostname,
  isSyncMessage,
  isSyncMeta,
  openBackup,
  readBackupFile,
  snapshotHash,
  SnapshotError,
  staleChunkKeys,
  summarize,
  SYNC_CHUNK_CHARS,
  SYNC_META_KEY,
  syncChunkKey,
  SyncTooLargeError,
  validateSnapshot,
  type Snapshot,
} from '@/src/storage/backup-core';
import { DEFAULT_SETTINGS } from '@/src/storage/settings';
import { CATALOG } from '@/src/lists/catalog';


const offByDefault = CATALOG.find((l) => !l.defaultEnabled)!.id;

const sample = (): Snapshot => ({
  settings: { ...DEFAULT_SETTINGS, defaultProfile: 'strict', theme: 'dark', gpc: false },
  sites: {
    'example.com': { enabled: false },
    'news.example.org': { enabled: true, profile: 'relaxed', allow: ['cdn.example.net'], hide: ['.promo', '#banner > div'] },
    'shop.example': { enabled: true, cosmetics: false },
  },
  lists: { [offByDefault]: true },
  userFilters: {
    enabled: true,
    text: '! mine\n||ads.example^\nexample.com##.ad\n',
    subscriptions: [{ id: 'abc123', url: 'https://lists.example/filters.txt', title: 'Example list', enabled: true, addedAt: 1 }],
  },
});

describe('validateSnapshot', () => {
  it('keeps a valid snapshot as it is', () => {
    expect(validateSnapshot(sample())).toEqual(sample());
  });

  it('fills in defaults and drops unknown fields, default sites and unknown lists', () => {
    const out = validateSnapshot({
      settings: { gpc: false, somethingNew: 1 },
      sites: { 'plain.example': { enabled: true }, 'kept.example': { enabled: true, scriptlets: false, autoReject: true } },
      lists: { 'no-such-list': true, [offByDefault]: false },
      extra: 'ignored',
    });
    expect(out.settings).toEqual({ ...DEFAULT_SETTINGS, gpc: false });
    expect(out.sites).toEqual({ 'kept.example': { enabled: true, scriptlets: false } });
    expect(out.lists).toEqual({});
    expect(out.userFilters).toEqual({ enabled: true, text: '', subscriptions: [] });
  });

  it.each([
    ['a non-object', 'nope'],
    ['an unknown level', { settings: { defaultProfile: 'paranoid' } }],
    ['a non-boolean switch', { settings: { gpc: 'yes' } }],
    ['a bad hostname', { settings: {}, sites: { 'Evil Host': { enabled: false } } }],
    ['a selector that escapes its rule', { settings: {}, sites: { 'a.example': { enabled: true, hide: ['a{}body{display:none'] } } }],
    ['an at-rule selector', { settings: {}, sites: { 'a.example': { enabled: true, hide: ['@import url(x)'] } } }],
    ['a bad allowed host', { settings: {}, sites: { 'a.example': { enabled: true, allow: ['https://x'] } } }],
    ['a switch set to true-ish', { settings: {}, sites: { 'a.example': { enabled: true, cosmetics: 0 } } }],
    ['a javascript: subscription', { settings: {}, userFilters: { subscriptions: [{ id: 'x1', url: 'javascript:alert(1)', enabled: true }] } }],
    ['a subscription with credentials', { settings: {}, userFilters: { subscriptions: [{ id: 'x1', url: 'https://u:p@a.example/f.txt', enabled: true }] } }],
    ['a malformed subscription id', { settings: {}, userFilters: { subscriptions: [{ id: '../x', url: 'https://a.example/f.txt', enabled: true }] } }],
    [
      'a list subscribed twice',
      {
        settings: {},
        userFilters: {
          subscriptions: [
            { id: 'a1', url: 'https://a.example/f.txt', enabled: true },
            { id: 'b1', url: 'https://a.example/f.txt', enabled: true },
          ],
        },
      },
    ],
    ['My filters over 1 MB', { settings: {}, userFilters: { text: 'x'.repeat(1024 * 1024 + 1) } }],
  ])('rejects %s', (_name, raw) => {
    expect(() => validateSnapshot(raw)).toThrow(SnapshotError);
  });

  it('accepts hostnames as URL.hostname writes them', () => {
    for (const h of ['example.com', 'xn--80ak6aa92e.com', '192.168.0.1', '[::1]', 'my_host.local']) expect(isHostname(h)).toBe(true);
    for (const h of ['', 'Example.com', 'a b', 'a/b', 'a..b', '.a']) expect(isHostname(h)).toBe(false);
  });

  it('summarises what a snapshot holds', () => {
    expect(summarize(sample())).toEqual({ sites: 3, pausedSites: 1, hiddenElements: 2, lists: 1, myFilters: 2, subscriptions: 1 });
  });
});

describe('canonical form', () => {
  it('ignores key order, so the hash is the same on every device', async () => {
    const a = sample();
    const b: Snapshot = {
      userFilters: a.userFilters,
      lists: a.lists,
      sites: Object.fromEntries(Object.entries(a.sites).reverse()),
      settings: Object.fromEntries(Object.entries(a.settings).reverse()) as Snapshot['settings'],
    };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
    expect(await snapshotHash(a)).toBe(await snapshotHash(b));
  });
});

describe('backup files', () => {
  const app = 'v0.6.0';
  const fast = { app, iterations: 100_000 };

  it('round-trips a plain backup', async () => {
    const file = await createBackup(sample(), { app });
    expect(file.encrypted).toBe(false);
    const read = readBackupFile(JSON.stringify(file));
    expect(await openBackup(read)).toEqual(sample());
  });

  it('round-trips an encrypted backup, and the file reveals nothing of the contents', async () => {
    const file = await createBackup(sample(), { ...fast, password: 'correct horse' });
    const text = JSON.stringify(file);
    expect(text).not.toContain('example.com');
    expect(text).not.toContain('ads.example');
    const read = readBackupFile(text);
    expect(read.encrypted).toBe(true);
    await expect(openBackup(read)).rejects.toThrow(BackupPasswordError);
    expect(await openBackup(read, 'correct horse')).toEqual(sample());
  });

  it('rejects a wrong password', async () => {
    const file = readBackupFile(JSON.stringify(await createBackup(sample(), { ...fast, password: 'correct horse' })));
    await expect(openBackup(file, 'wrong horse')).rejects.toThrow(BackupPasswordError);
  });

  it('binds the header to the ciphertext', async () => {
    const file = await createBackup(sample(), { ...fast, password: 'correct horse' });
    if (!file.encrypted) throw new Error('expected an encrypted file');
    const tampered = { ...file, kdf: { ...file.kdf, iterations: file.kdf.iterations + 1 } };
    await expect(openBackup(readBackupFile(JSON.stringify(tampered)), 'correct horse')).rejects.toThrow(BackupPasswordError);
  });

  it('validates the snapshot inside an encrypted file too', async () => {
    const bad = { ...sample(), sites: { 'a.example': { enabled: true, hide: ['}body{'] } } } as unknown as Snapshot;
    const file = readBackupFile(JSON.stringify(await createBackup(bad, { ...fast, password: 'correct horse' })));
    await expect(openBackup(file, 'correct horse')).rejects.toThrow(SnapshotError);
  });

  it.each([
    ['not JSON', 'hello'],
    ['another format', JSON.stringify({ format: 'other', version: 1 })],
    ['a newer version', JSON.stringify({ format: 'velum-backup', version: 2, encrypted: false, data: {} })],
    [
      'a weak key derivation',
      JSON.stringify({
        format: 'velum-backup',
        version: 1,
        encrypted: true,
        kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: 1000, salt: 'AA==' },
        cipher: { name: 'AES-GCM', iv: 'AA==' },
        data: 'AA==',
      }),
    ],
  ])('rejects %s', (_name, text) => {
    expect(() => readBackupFile(text)).toThrow(SnapshotError);
  });
});

describe('sync storage', () => {
  it('round-trips a snapshot through chunks', async () => {
    const { meta, items } = await encodeForSync(sample(), 42);
    expect(isSyncMeta(meta)).toBe(true);
    expect(items[SYNC_META_KEY]).toEqual(meta);
    expect(meta.hash).toBe(await snapshotHash(sample()));
    for (const [k, v] of Object.entries(items)) {
      // Chrome's per-item limit counts the key and the JSON value.
      expect(k.length + JSON.stringify(v).length).toBeLessThanOrEqual(8192);
    }
    expect(await decodeFromSync(meta, items)).toEqual(sample());
  });

  it('splits large snapshots and waits for every chunk', async () => {
    // Random-ish text compresses poorly, so this takes several chunks.
    const text = Array.from({ length: 2500 }, (_, i) => `||h${(i * 7919).toString(36)}${i}.example^`).join('\n');
    const big = { ...sample(), userFilters: { ...sample().userFilters, text } };
    const { meta, items } = await encodeForSync(big);
    expect(meta.chunks).toBeGreaterThan(1);
    const partial = { ...items };
    delete partial[syncChunkKey(meta.chunks - 1)];
    expect(await decodeFromSync(meta, partial)).toBeNull();
    expect(await decodeFromSync(meta, items)).toEqual(big);
  });

  it('ignores chunks that do not match the meta hash (another write in flight)', async () => {
    const one = await encodeForSync(sample());
    const two = await encodeForSync({ ...sample(), settings: { ...DEFAULT_SETTINGS } });
    expect(await decodeFromSync(two.meta, one.items)).toBeNull();
  });

  it('refuses a snapshot too large for browser sync', async () => {
    const text = Array.from({ length: 20000 }, (_, i) => `||${crypto.randomUUID()}.example^$third-party,domain=${i}.example`).join('\n');
    await expect(encodeForSync({ ...sample(), userFilters: { ...sample().userFilters, text } })).rejects.toThrow(SyncTooLargeError);
  });

  it('finds chunks left over from a larger snapshot', () => {
    expect(staleChunkKeys(['velum:meta', 'velum:0', 'velum:1', 'velum:2', 'other'], 1)).toEqual(['velum:1', 'velum:2']);
  });

  it('rejects malformed meta', () => {
    const meta = { format: 1, hash: 'a'.repeat(64), chunks: 1, updatedAt: 0 };
    expect(isSyncMeta(meta)).toBe(true);
    expect(isSyncMeta({ ...meta, hash: 'xyz' })).toBe(false);
    expect(isSyncMeta({ ...meta, chunks: 0 })).toBe(false);
    expect(isSyncMeta({ ...meta, chunks: Math.ceil(200_000 / SYNC_CHUNK_CHARS) })).toBe(false);
  });

  it('accepts only known sync messages', () => {
    expect(isSyncMessage({ type: 'sync:enable', start: 'pull' })).toBe(true);
    expect(isSyncMessage({ type: 'sync:enable', start: 'merge' })).toBe(false);
    expect(isSyncMessage({ type: 'sync:now' })).toBe(true);
    expect(isSyncMessage({ type: 'sync:other' })).toBe(false);
  });
});
