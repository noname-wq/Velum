/// <reference types="chrome" />
import { expect, test } from './fixtures';
import { readJson, serve } from './helpers';

const SITE = 'https://www.bbc.com/velum-devtools-test';
const PAGE = `<!doctype html><html><head><title>DevTools test</title></head><body>
  <img src="https://securepubads.g.doubleclick.net/pagead/ad.gif">
</body></html>`;

test('the manifest adds a DevTools page that creates the Velum panel', () => {
  const manifest = readJson<{ devtools_page?: string }>('manifest.json');
  expect(manifest.devtools_page).toBe('devtools.html');
});

// Playwright cannot open DevTools, so the panel is opened as a page with the
// inspected tab in `?tab=`; inside DevTools it reads `inspectedWindow.tabId`.
test('the panel shows the request log of one tab, without a tab picker', async ({ context, sw }) => {
  const page = await context.newPage();
  await serve(page, SITE, PAGE);
  await page.goto(SITE);
  const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'https://www.bbc.com/*' }))[0]!.id!);
  await expect
    .poll(() =>
      sw.evaluate(async (id) => {
        const log = (await chrome.storage.session.get(`log:${id}`))[`log:${id}`] as { entries: { url: string; rule?: unknown }[] } | undefined;
        return Boolean(log?.entries.find((e) => e.url.includes('doubleclick'))?.rule);
      }, tabId),
    )
    .toBe(true);

  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${new URL(sw.url()).host}/devtools-panel.html?tab=${tabId}`);
  await expect(panel.getByText('DevTools test')).toBeVisible();
  await expect(panel.getByRole('combobox', { name: 'Tab' })).toHaveCount(0);
  await expect(panel.locator('[data-outcome="blocked"]', { hasText: 'doubleclick.net' })).toBeVisible();

  // Requests made after the panel opened appear without a reload.
  await page.evaluate(() => {
    const img = document.createElement('img');
    img.src = 'https://www.google-analytics.com/collect?v=1';
    document.body.append(img);
  });
  await expect(panel.locator('[data-outcome="blocked"]', { hasText: 'google-analytics.com' })).toBeVisible({ timeout: 10_000 });
});

test('the panel waits for a tab that has no log yet', async ({ context, sw }) => {
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${new URL(sw.url()).host}/devtools-panel.html?tab=987654`);
  await expect(panel.getByText('Nothing logged yet')).toBeVisible();
  await expect(panel.getByText('Reload the page')).toBeVisible();
});
