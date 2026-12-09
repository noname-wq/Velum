/// <reference types="chrome" />
// “My filters” and subscriptions, end to end: written in the dashboard,
// compiled there (or in the offscreen document), applied by the background.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page, Worker } from '@playwright/test';
import { expect, test } from './fixtures';

let server: Server;
let port: number;
let listBody = '';

const PAGE = (port: number) => `<!doctype html><html><body>
  <div class="promo" id="promo">promo</div>
  <div class="everywhere-ad" id="everywhere">ad</div>
  <div class="sponsored-ad" id="lifted">sponsored</div>
  <div class="listed" id="listed">from the subscription</div>
  <p id="text">Article</p>
  <img src="http://blocked.velum-local.test:${port}/ad.gif">
</body></html>`;

test.beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/list.txt') return void res.writeHead(200, { 'content-type': 'text/plain' }).end(listBody);
    if (req.url === '/page') return void res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE(port));
    res.writeHead(200).end('');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
test.afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const SITE = () => `http://page.velum-local.test:${port}/page`;

const display = (page: Page, id: string) => page.locator(`#${id}`).evaluate((el) => getComputedStyle(el).display);

const userRules = (sw: Worker) =>
  sw.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).filter((r) => r.id >= 10_000 && r.id < 30_000));

async function openPage(page: Page) {
  const blocked: string[] = [];
  page.on('requestfailed', (r) => {
    if (r.failure()?.errorText.includes('ERR_BLOCKED_BY_CLIENT')) blocked.push(new URL(r.url()).hostname);
  });
  await page.goto(SITE());
  return blocked;
}

test('My filters: written, checked, saved and applied', async ({ context, sw }) => {
  const dash = await context.newPage();
  await dash.goto(`chrome-extension://${new URL(sw.url()).host}/dashboard.html#/rules`);
  const editor = dash.getByRole('textbox', { name: 'My filters' });
  await editor.fill(
    [
      '! Velum test filters',
      '||blocked.velum-local.test^',
      'page.velum-local.test##.promo',
      '##.everywhere-ad',
      'page.velum-local.test#@#.sponsored-ad',
      'page.velum-local.test##+js(set-constant, velumFlag, true)',
      'page.velum-local.test##+js(no-such-scriptlet)',
    ].join('\n'),
  );

  // The editor checks the filters as they are typed.
  const problems = dash.getByRole('list', { name: 'Problems' });
  await expect(problems).toContainText('Unknown scriptlet no-such-scriptlet');
  await expect(problems).toContainText('Line 7');
  await expect(dash.locator('#mine-summary')).toContainText('6 filters: 1 network rule, 2 hiding rules, 1 scriptlet');

  await dash.getByRole('button', { name: 'Save' }).click();
  await expect(dash.getByText('Saved', { exact: true })).toBeVisible();
  await expect.poll(async () => (await userRules(sw)).map((r) => r.condition.urlFilter)).toEqual(['||blocked.velum-local.test^']);

  const page = await context.newPage();
  const blocked = await openPage(page);
  await expect.poll(() => blocked).toContain('blocked.velum-local.test');
  await expect.poll(() => display(page, 'promo')).toBe('none');
  await expect.poll(() => display(page, 'everywhere')).toBe('none');
  await expect.poll(() => page.evaluate(() => (window as { velumFlag?: boolean }).velumFlag)).toBe(true);
  // EasyList hides `.sponsored-ad` everywhere; the user's exception lifts it here.
  expect(await display(page, 'lifted')).toBe('block');
  expect(await display(page, 'text')).toBe('block');

  // Test on a page: the unsaved text, checked against the tab.
  await dash.bringToFront();
  // The tab is offered once its request log is written.
  await expect(dash.getByRole('option', { name: /page\.velum-local\.test/ })).toBeAttached();
  await dash.getByRole('button', { name: 'Test', exact: true }).click();
  const report = dash.locator('#test-report');
  await expect(report).toContainText('||blocked.velum-local.test^');
  await expect(report).toContainText('page.velum-local.test##.promo');

  // Switched off: nothing of it applies any more.
  await dash.getByRole('switch', { name: 'Use my filters' }).click();
  await expect.poll(async () => (await userRules(sw)).length).toBe(0);
  await page.reload();
  await expect.poll(() => display(page, 'lifted')).toBe('none');
  expect(await display(page, 'promo')).toBe('block');
});

test('subscriptions: added, applied, refreshed by the background and removed', async ({ context, sw }) => {
  listBody = ['[Adblock Plus 2.0]', '! Title: Velum test list', 'page.velum-local.test##.listed', '||blocked.velum-local.test^$image'].join('\n');
  const dash = await context.newPage();
  await dash.goto(`chrome-extension://${new URL(sw.url()).host}/dashboard.html#/rules`);
  await dash.getByRole('textbox', { name: 'Address of a filter list' }).fill(`http://list.velum-local.test:${port}/list.txt`);
  await dash.getByRole('button', { name: 'Subscribe' }).click();
  await expect(dash.getByText('Velum test list')).toBeVisible();
  await expect(dash.getByText('2 filters: 1 network rule, 1 hiding rule, 0 scriptlets')).toBeVisible();
  await expect.poll(async () => (await userRules(sw)).length).toBe(1);

  const page = await context.newPage();
  const blocked = await openPage(page);
  await expect.poll(() => display(page, 'listed')).toBe('none');
  await expect.poll(() => blocked).toContain('blocked.velum-local.test');

  // A stale list is compiled again in the offscreen document, without the dashboard.
  listBody = ['! Title: Velum test list', 'page.velum-local.test##.promo'].join('\n');
  await dash.close();
  await sw.evaluate(async () => {
    const { userFilters } = (await chrome.storage.local.get('userFilters')) as { userFilters: { subscriptions: { id: string }[] } };
    const key = `userFilterData:${userFilters.subscriptions[0]!.id}`;
    const stored = (await chrome.storage.local.get(key))[key] as { checkedAt: number };
    // Pretend the last download was two days ago, then let the hourly alarm look.
    await chrome.storage.local.set({ [key]: { ...stored, checkedAt: Date.now() - 2 * 86_400_000 } });
    await chrome.alarms.create('velum-user-filters', { when: Date.now() });
  });
  await expect.poll(async () => (await userRules(sw)).length, { timeout: 20_000 }).toBe(0);
  await page.reload();
  await expect.poll(() => display(page, 'promo')).toBe('none');
  expect(await display(page, 'listed')).toBe('block');

  // Invalid addresses are refused before anything is downloaded.
  const ui = await context.newPage();
  await ui.goto(`chrome-extension://${new URL(sw.url()).host}/dashboard.html#/rules`);
  await ui.getByRole('textbox', { name: 'Address of a filter list' }).fill('ftp://example.com/list.txt');
  await ui.getByRole('button', { name: 'Subscribe' }).click();
  await expect(ui.locator('#add-error')).toContainText('full address');

  await ui.getByRole('button', { name: 'Remove Velum test list' }).click();
  await expect(ui.getByText('Velum test list')).toHaveCount(0);
  await page.reload();
  await expect.poll(() => display(page, 'promo')).toBe('block');
});
