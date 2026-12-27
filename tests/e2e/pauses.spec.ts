/// <reference types="chrome" />
import type { Page, Worker } from '@playwright/test';
import { expect, test } from './fixtures';

const HOST = 'www.bbc.com';
const AD = 'https://securepubads.g.doubleclick.net/pagead/ad.gif';

/** Opens the test page; `seen.ad` counts the ad requests Velum let through. */
async function openSite(page: Page) {
  const seen = { ad: 0 };
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url === AD) seen.ad++;
    return url.startsWith(`https://${HOST}/`)
      ? route.fulfill({ contentType: 'text/html', body: `<!doctype html><h1>Pause</h1><img src="${AD}">` })
      : route.fulfill({ status: 200, body: '' });
  });
  await page.goto(`https://${HOST}/velum-pause`);
  return seen;
}

const paused = (sw: Worker) =>
  sw.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).find((r) => r.id === 1)?.condition.requestDomains ?? []);
const stored = (sw: Worker) =>
  sw.evaluate(async () => ({
    sites: (await chrome.storage.local.get('sites')).sites ?? {},
    pauses: ((await chrome.storage.session.get('pauses')).pauses ?? {}) as Record<string, { kind: string; until?: number; tab?: number }>,
  }));

/** The popup as a page, showing the test page's tab. */
async function openPopup(page: Page, sw: Worker) {
  const tab = await sw.evaluate(async (host) => (await chrome.tabs.query({ url: `https://${host}/*` }))[0], HOST);
  await page.addInitScript((t) => {
    const query = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = ((q: chrome.tabs.QueryInfo) => (q.active ? Promise.resolve([t]) : query(q))) as typeof chrome.tabs.query;
  }, tab);
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`);
}

test('a site can be paused for a while or until its tab closes', async ({ context, sw }) => {
  const page = await context.newPage();
  const seen = await openSite(page);
  expect(seen.ad).toBe(0);

  const popup = await context.newPage();
  await openPopup(popup, sw);
  await popup.getByRole('switch', { name: 'Protection on this site' }).click();
  await expect(popup.getByRole('radio', { name: 'Always' })).toBeChecked();

  // For ten minutes: the pause is kept apart from the site's settings.
  await popup.getByRole('radio', { name: '10 min' }).click();
  await expect(popup.getByText(/Protection comes back at/)).toBeVisible();
  await expect.poll(() => stored(sw)).toMatchObject({ sites: {}, pauses: { [HOST]: { kind: '10min' } } });
  await expect.poll(() => paused(sw)).toEqual([HOST]);
  await page.reload();
  expect(seen.ad).toBe(1);

  // The popup remembers the choice, and Sites shows when it ends.
  await popup.reload();
  await expect(popup.getByRole('radio', { name: '10 min' })).toBeChecked();
  const dash = await context.newPage();
  await dash.goto(`chrome-extension://${new URL(sw.url()).host}/dashboard.html#/sites`);
  await expect(dash.getByText(/^Paused until \d/)).toBeVisible();

  // Its time is up: protection comes back by itself.
  await sw.evaluate(async (host) => chrome.storage.session.set({ pauses: { [host]: { kind: '10min', until: Date.now() + 1500 } } }), HOST);
  await expect.poll(() => paused(sw), { timeout: 45_000 }).toEqual([]);
  expect((await stored(sw)).pauses).toEqual({});
  seen.ad = 0;
  await page.reload();
  expect(seen.ad).toBe(0);

  // Until the tab closes.
  await popup.reload();
  await popup.getByRole('switch', { name: 'Protection on this site' }).click();
  await popup.getByRole('radio', { name: 'This tab' }).click();
  await expect.poll(() => paused(sw)).toEqual([HOST]);
  await expect(dash.getByText('Paused until its tab closes')).toBeVisible();
  await page.close();
  await expect.poll(() => paused(sw)).toEqual([]);
  expect(await stored(sw)).toEqual({ sites: {}, pauses: {} });
});

test('the popup shows and ends a pause the page has from its parent domain', async ({ context, sw }) => {
  await sw.evaluate(() => chrome.storage.local.set({ sites: { 'bbc.com': { enabled: false, profile: 'strict' } } }));
  await expect.poll(() => paused(sw)).toEqual(['bbc.com']);
  const page = await context.newPage();
  const seen = await openSite(page);
  expect(seen.ad).toBe(1);

  const popup = await context.newPage();
  await openPopup(popup, sw);
  const toggle = popup.getByRole('switch', { name: 'Protection on this site' });
  await expect(toggle).not.toBeChecked();
  await expect(popup.getByText(/bbc\.com/).filter({ hasNotText: HOST }).first()).toBeVisible();
  await toggle.click();
  await expect.poll(() => paused(sw)).toEqual([]);
  // The level stays where it is set, and a change goes there too.
  await expect(popup.getByRole('radio', { name: 'Strict' })).toBeChecked();
  await popup.getByRole('radio', { name: 'Relaxed' }).click();
  await expect.poll(async () => (await stored(sw)).sites).toMatchObject({ 'bbc.com': { profile: 'relaxed' } });
  expect(Object.keys((await stored(sw)).sites)).toEqual(['bbc.com']);
  await page.reload();
  expect(seen.ad).toBe(1);
});
