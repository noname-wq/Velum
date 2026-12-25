/// <reference types="chrome" />
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from './fixtures';

type UserFilters = { text: string; subscriptions: { id: string; url: string; enabled: boolean }[] };

let server: http.Server;
let list = '';
test.beforeAll(async () => {
  server = http.createServer((_, res) => res.writeHead(200, { 'content-type': 'text/plain' }).end('! Title: Mine\n||listed.velum-local.test^\n'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  list = `http://list.velum-local.test:${(server.address() as AddressInfo).port}/list.txt`;
});
test.afterAll(() => server.close());

test('a uBlock Origin backup is previewed and added to what is there', async ({ context, sw }) => {
  await sw.evaluate(() =>
    chrome.storage.local.set({
      sites: { 'kept.example': { enabled: false } },
      userFilters: { enabled: true, text: '||mine.example^\n', subscriptions: [] },
    }),
  );
  const page = await context.newPage();
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/dashboard.html#/settings?section=backup`);
  const input = page.getByLabel('File from uBlock Origin');
  const pick = (text: string) => input.setInputFiles({ name: 'my-ublock-backup.txt', mimeType: 'text/plain', buffer: Buffer.from(text) });

  await pick('{"format":"velum-backup"}');
  await expect(page.getByRole('alert')).toHaveText('Not a uBlock Origin backup');

  const backup = JSON.stringify({
    userSettings: { importedLists: [list] },
    selectedFilterLists: ['user-filters', 'easylist', 'UKR-0', 'POL-0', list],
    whitelist: ['chrome-extension-scheme', 'trusted.example', 'https://one.example/page'],
    dynamicFilteringString: 'behind-the-scene * * noop\n* * 3p-frame block',
    hostnameSwitchesString: '',
    userFilters: '||mine.example^\n||ads.velum-local.test^\nexample.com##+js(trusted-set-cookie, a, b)',
  });
  await pick(backup);
  const preview = page.getByRole('region', { name: 'What the import adds' });
  for (const line of ['1 filter to My filters', '1 filter as a comment', 'Lists to switch on: Ukrainian', '1 subscription: list.velum-local.test – list.txt', '1 trusted site, paused', 'does not include: POL-0', '1 trusted page or pattern', '1 dynamic filtering rule']) {
    await expect(preview).toContainText(line);
  }
  // Nothing is stored before the user agrees.
  expect(await sw.evaluate(async () => ((await chrome.storage.local.get('userFilters')).userFilters as { text: string }).text)).toBe('||mine.example^\n');

  await preview.getByRole('button', { name: 'Add to Velum' }).click();
  await expect(page.getByText('Added', { exact: true })).toBeVisible();
  const stored = (await sw.evaluate(() => chrome.storage.local.get(['sites', 'lists', 'userFilters']))) as { sites: unknown; lists: unknown; userFilters: UserFilters };
  expect(stored.sites).toEqual({ 'kept.example': { enabled: false }, 'trusted.example': { enabled: false } });
  expect(stored.lists).toEqual({ 'adguard-ukrainian': true });
  expect(stored.userFilters.text).toMatch(/^\|\|mine\.example\^\n\n! Imported from uBlock Origin, .+\n\|\|ads\.velum-local\.test\^\n! example\.com##\+js\(trusted-/);
  expect(stored.userFilters.subscriptions).toMatchObject([{ url: list, enabled: true }]);
  // My filters apply, and the background downloads the list: three network rules.
  await expect
    .poll(() => sw.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).filter((r) => r.id >= 10000 && r.id < 30000).length), { timeout: 20_000 })
    .toBe(3);

  // The same file again has nothing to add.
  await pick(backup);
  await expect(preview).toContainText('nothing new');
  await expect(preview.getByRole('button', { name: 'Add to Velum' })).toHaveCount(0);
});
