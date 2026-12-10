/// <reference types="chrome" />
import { readFile } from 'node:fs/promises';
import { expect, test } from './fixtures';

type Settings = { gpc?: boolean; defaultProfile?: string };

test('an encrypted backup restores settings, sites and My filters', async ({ context, sw }) => {
  const id = new URL(sw.url()).host;
  await sw.evaluate(async () => {
    const settings = (await chrome.storage.local.get('settings')).settings ?? {};
    await chrome.storage.local.set({
      settings: { ...settings, defaultProfile: 'strict', gpc: false },
      sites: { 'paused.example': { enabled: false }, 'zapped.example': { enabled: true, hide: ['.promo'] } },
      userFilters: { enabled: true, text: '||ads.backup-test.example^\n', subscriptions: [] },
    });
  });
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/dashboard.html#/settings?section=backup`);

  // Export with a password: the file does not reveal its contents.
  await page.getByLabel('Backup password', { exact: true }).fill('correct horse battery');
  await page.getByLabel('Repeat backup password').fill('correct horse battery');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export backup' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^velum-backup-\d{4}-\d{2}-\d{2}\.json$/);
  const text = await readFile((await download.path())!, 'utf8');
  expect(JSON.parse(text)).toMatchObject({ format: 'velum-backup', version: 1, encrypted: true });
  expect(text).not.toContain('paused.example');

  // Lose everything, then restore.
  await sw.evaluate(() => chrome.storage.local.remove(['sites', 'userFilters', 'userFilterData:mine']));
  await sw.evaluate(async () => {
    const settings = (await chrome.storage.local.get('settings')).settings ?? {};
    await chrome.storage.local.set({ settings: { ...settings, defaultProfile: 'balanced', gpc: true } });
  });
  await page.getByLabel('Backup file').setInputFiles({ name: 'velum-backup.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await page.getByLabel('Password of the backup').fill('wrong password');
  await page.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByRole('alert')).toContainText('Wrong password');
  await page.getByLabel('Password of the backup').fill('correct horse battery');
  await page.getByRole('button', { name: 'Open' }).click();
  const contents = page.getByRole('region', { name: 'Backup contents' });
  await expect(contents).toContainText('2 sites');
  await expect(contents).toContainText('1 hidden element');
  await contents.getByRole('button', { name: 'Replace my settings' }).click();
  await expect(page.getByText('Restored')).toBeVisible();

  const restored = (await sw.evaluate(() => chrome.storage.local.get(['settings', 'sites', 'userFilters', 'userFilterData:mine']))) as {
    settings: Settings;
    sites: Record<string, unknown>;
    userFilters: unknown;
    'userFilterData:mine'?: { data?: { network?: unknown[] } };
  };
  expect(restored.settings).toMatchObject({ defaultProfile: 'strict', gpc: false });
  expect(Object.keys(restored.sites).sort()).toEqual(['paused.example', 'zapped.example']);
  expect(restored.userFilters).toEqual({ enabled: true, text: '||ads.backup-test.example^\n', subscriptions: [] });
  // My filters were compiled during the import and apply at once.
  expect(restored['userFilterData:mine']?.data?.network?.length).toBe(1);
  await expect
    .poll(() => sw.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).some((r) => r.id >= 10000 && r.id < 30000)))
    .toBe(true);
});

test('sync pushes local changes, pulls other browsers’ and clears the account when turned off', async ({ context, sw }) => {
  const id = new URL(sw.url()).host;
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/dashboard.html#/settings?section=sync`);
  const toggle = page.getByRole('switch', { name: 'Sync across browsers' });

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByText(/Last synced/)).toBeVisible();
  const first = await sw.evaluate(() => chrome.storage.sync.get(null));
  expect(first['velum:meta']).toMatchObject({ format: 1, chunks: 1 });

  // A local change is pushed after a short delay.
  await page.getByRole('switch', { name: 'Send Global Privacy Control' }).click();
  await expect
    .poll(() => sw.evaluate(async () => ((await chrome.storage.sync.get('velum:meta'))['velum:meta'] as { hash: string }).hash), { timeout: 10_000 })
    .not.toBe((first['velum:meta'] as { hash: string }).hash);
  expect(await sw.evaluate(async () => ((await chrome.storage.local.get('settings')).settings as Settings).gpc)).toBe(false);

  // Another browser writes the earlier snapshot back: it is pulled and applied.
  await sw.evaluate((items) => chrome.storage.sync.set(items), first);
  await expect
    .poll(() => sw.evaluate(async () => ((await chrome.storage.local.get('settings')).settings as Settings).gpc))
    .toBe(true);
  await expect(page.getByRole('switch', { name: 'Send Global Privacy Control' })).toHaveAttribute('aria-checked', 'true');

  // Turning sync off removes Velum's data from the account.
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect.poll(() => sw.evaluate(async () => Object.keys(await chrome.storage.sync.get(null)))).toEqual([]);

  // Turning it on again with data in the account asks which to keep.
  await sw.evaluate((items) => chrome.storage.sync.set(items), first);
  await toggle.click();
  const choice = page.getByRole('region', { name: 'Start sync' });
  await expect(choice).toContainText('already has Velum settings');
  await choice.getByRole('button', { name: 'Use the synced settings' }).click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(choice).toBeHidden();
});
