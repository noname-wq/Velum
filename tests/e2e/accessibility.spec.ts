/// <reference types="chrome" />
// Checks every page of Velum against WCAG 2.2 AA with axe-core, in light and dark. Automatic checks find
// missing names, wrong roles and weak contrast; they do not replace trying the pages with a screen reader.
import AxeBuilder from '@axe-core/playwright';
import type { Page, Worker } from '@playwright/test';
import { expect, test } from './fixtures';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const SITE = 'https://news.velum-local.test/';
const PAGE = `<!doctype html><html lang="en"><title>News</title><h1>News</h1><div class="ad-banner">ad</div>
<script src="https://www.google-analytics.com/analytics.js"></script><img src="https://ad.doubleclick.net/x.gif" alt="">`;
const FILTERS = '||ads.example^\nnews.example##.promo\nnews.example##+js(nope)\n! a comment\n||broken.example^$nonsense';

const origin = (sw: Worker) => `chrome-extension://${new URL(sw.url()).host}`;

/** What axe found, one line per element, so a failure says what to fix. */
async function problems(page: Page, name: string): Promise<string[]> {
  // Colours fade between states; a colour in between would be measured.
  await page.addStyleTag({ content: '*, ::before, ::after { transition: none !important; animation: none !important; }' });
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  return violations.flatMap((v) => v.nodes.map((n) => `${name}: ${v.id} (${v.impact}) ${n.target.join(' ')} — ${n.any[0]?.message ?? n.all[0]?.message ?? n.none[0]?.message ?? v.help}`));
}

/** Runs `look` in light and dark and collects what is wrong. */
async function inBothThemes(page: Page, name: string, ready: () => Promise<unknown>): Promise<string[]> {
  const found: string[] = [];
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.reload();
    await ready();
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    found.push(...(await problems(page, `${name}, ${colorScheme}`)));
  }
  return found;
}

/** A web page with blocked requests in the front tab, so that the popup and the log have something to show. */
async function openSite(page: Page, sw: Worker): Promise<number> {
  await page.route(/^https?:/, (route) => route.fulfill({ contentType: 'text/html', body: route.request().url() === SITE ? PAGE : '' }));
  await page.goto(SITE);
  return sw.evaluate(async (url) => (await chrome.tabs.query({ url: `${url}*` }))[0]!.id!, SITE);
}

test('dashboard', async ({ context, sw }) => {
  test.setTimeout(120_000);
  const tab = await openSite(await context.newPage(), sw);
  await sw.evaluate(async (text) => {
    await chrome.storage.local.set({
      userFilters: { enabled: true, text, subscriptions: [] },
      sites: { 'news.example': { enabled: false }, 'shop.example': { enabled: true, profile: 'strict', hide: ['.promo'] } },
    });
  }, FILTERS);
  const found: string[] = [];
  const page = await context.newPage();
  for (const route of ['overview', 'insights', 'lists', 'tweaks', 'sites', 'rules', `logger?tab=${tab}`, 'settings', 'welcome', 'report?url=https%3A%2F%2Fnews.example%2F']) {
    await page.goto(`${origin(sw)}/dashboard.html#/${route}`);
    found.push(...(await inBothThemes(page, route, () => page.locator('main h1, main h2').first().waitFor())));
  }
  expect(found).toEqual([]);
});

test('dashboard: narrow windows, search and an open request', async ({ context, sw }) => {
  const tab = await openSite(await context.newPage(), sw);
  const page = await context.newPage();
  const found: string[] = [];
  await page.goto(`${origin(sw)}/dashboard.html#/logger?tab=${tab}`);
  const row = page.getByRole('button', { name: /google-analytics/ }).first();
  const open = async () => {
    await row.click();
    await expect(page.getByText('google-analytics.com/analytics.js').nth(1)).toBeVisible();
  };
  found.push(...(await inBothThemes(page, 'open request', open)));
  found.push(...(await inBothThemes(page, 'on this page', async () => {
    await row.waitFor();
    await page.getByRole('radio', { name: 'On this page' }).click();
  })));
  found.push(...(await inBothThemes(page, 'search', async () => {
    await row.waitFor();
    await page.keyboard.press('Control+k');
    await page.getByRole('dialog').waitFor();
    await page.keyboard.type('s');
  })));
  await page.setViewportSize({ width: 360, height: 700 });
  for (const route of ['overview', 'lists', 'settings']) {
    await page.goto(`${origin(sw)}/dashboard.html#/${route}`);
    found.push(...(await inBothThemes(page, `${route}, 360 px`, () => page.locator('main h1, main h2').first().waitFor())));
  }
  expect(found).toEqual([]);
});

test('popup', async ({ context, sw }) => {
  const tab = await openSite(await context.newPage(), sw);
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 380, height: 600 });
  const found: string[] = [];
  for (const [name, url] of [['popup', SITE], ['popup, not a web page', 'chrome://settings/']] as const) {
    // Opened as a page, the popup would see itself as the active tab.
    await popup.addInitScript(
      ([id, url]) => {
        chrome.tabs.query = (async () => [{ id, url }]) as unknown as typeof chrome.tabs.query;
      },
      [tab, url] as const,
    );
    await popup.goto(`${origin(sw)}/popup.html`);
    found.push(...(await inBothThemes(popup, name, () => popup.locator('button').first().waitFor())));
    if (url !== SITE) continue;
    await sw.evaluate(() => chrome.storage.local.set({ sites: { 'news.velum-local.test': { enabled: false } } }));
    found.push(...(await inBothThemes(popup, 'popup, paused', () => popup.getByRole('heading', { name: 'Pause for' }).waitFor())));
  }
  expect(found).toEqual([]);
});

test('warning, unwrap and DevTools pages', async ({ context, sw }) => {
  const found: string[] = [];
  const page = await context.newPage();
  for (const [name, path, ready] of [
    ['warning', '/warning.html#http://phishing.example/login', 'h1'],
    ['unwrap', '/unwrap.html#https://redirect.example/?to=nowhere', 'h1'],
    ['devtools', '/devtools-panel.html?tab=999999', 'body *'],
  ] as const) {
    await page.goto(`${origin(sw)}${path}`);
    found.push(...(await inBothThemes(page, name, () => page.locator(ready).first().waitFor())));
  }
  expect(found).toEqual([]);
});
