/// <reference types="chrome" />
// Keyboard shortcuts and the right-click menu. Playwright can press neither: the
// browser's own events are dispatched in the background instead.
import type { Page, Worker } from '@playwright/test';
import { expect, test } from './fixtures';
import { serve } from './helpers';

const HOST = 'quick-actions.example';
const PAGE = `https://${HOST}/`;

type Dispatching = { dispatch: (...args: unknown[]) => void };

const command = (sw: Worker, name: string) =>
  sw.evaluate(async ([n, url]) => {
    const [tab] = await chrome.tabs.query({ url });
    (chrome.commands.onCommand as unknown as Dispatching).dispatch(n, tab);
  }, [name, `${PAGE}*`] as const);

const menuClick = (sw: Worker, id: string) =>
  sw.evaluate(async ([menuItemId, url]) => {
    const [tab] = await chrome.tabs.query({ url });
    (chrome.contextMenus.onClicked as unknown as Dispatching).dispatch({ menuItemId }, tab);
  }, [id, `${PAGE}*`] as const);

const sites = (sw: Worker) => sw.evaluate(async () => (await chrome.storage.local.get('sites')).sites ?? {});
/** Whether the menu has an item: `update` rejects for one that does not exist. */
const hasItem = (sw: Worker, id: string) =>
  sw.evaluate((i) => chrome.contextMenus.update(i, { enabled: true }).then(() => true, () => false), id);

const openSite = async (page: Page) => {
  await serve(page, PAGE, '<!doctype html><h1>Quick actions</h1><p>Text</p>');
  await page.goto(PAGE);
};

test('shortcuts pause and resume the site, start the zapper and open the log', async ({ context, sw }) => {
  const page = await context.newPage();
  await openSite(page);

  // The page reloads once the pause has reached the rules.
  let reload = page.waitForEvent('load');
  await command(sw, 'pause');
  await reload;
  expect(await sites(sw)).toEqual({ [HOST]: { enabled: false } });
  expect(
    await sw.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).find((r) => r.id === 1)?.condition.requestDomains),
  ).toEqual([HOST]);
  reload = page.waitForEvent('load');
  await command(sw, 'pause');
  await reload;
  expect(Object.values(await sites(sw)).some((s) => (s as { enabled: boolean }).enabled === false)).toBe(false);

  await command(sw, 'zap');
  await expect(page.locator('velum-zapper')).toContainText('Point at something on the page');

  const opened = context.waitForEvent('page');
  await command(sw, 'log');
  expect((await opened).url()).toContain('/dashboard.html#/logger?tab=');
});

test('the menu follows its switch and the interface language', async ({ context, sw }) => {
  await expect.poll(() => hasItem(sw, 'pause')).toBe(true);
  const page = await context.newPage();
  await openSite(page);
  const reload = page.waitForEvent('load');
  await menuClick(sw, 'pause');
  await reload;
  expect(await sites(sw)).toEqual({ [HOST]: { enabled: false } });

  const dash = await context.newPage();
  await dash.goto(`chrome-extension://${new URL(sw.url()).host}/dashboard.html#/settings`);
  await expect(dash.getByRole('heading', { name: 'Keyboard shortcuts and menu' })).toBeVisible();
  await expect(dash.getByText('Open the request log of this tab')).toBeVisible();
  await dash.getByRole('switch', { name: 'Velum in the right-click menu' }).click();
  await expect.poll(() => hasItem(sw, 'pause')).toBe(false);
  await dash.getByRole('switch', { name: 'Velum in the right-click menu' }).click();
  await expect.poll(() => hasItem(sw, 'pause')).toBe(true);
});
