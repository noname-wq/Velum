/// <reference types="chrome" />
import { expect, test } from './fixtures';
import { readJson, serve } from './helpers';
import type { TabLog } from '../../src/engine/request-log-core';

const SITE = 'https://www.bbc.com/velum-log-test';
const PAGE = `<!doctype html><html><body>
  <h1>Request log test</h1>
  <script src="/app.js"></script>
  <img src="https://securepubads.g.doubleclick.net/pagead/ad.gif">
  <script src="https://www.googletagmanager.com/gtag/js?id=G-TEST"></script>
</body></html>`;

async function readLog(sw: import('@playwright/test').Worker): Promise<TabLog | undefined> {
  return sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://www.bbc.com/*' });
    const key = `log:${tab!.id}`;
    return (await chrome.storage.session.get(key))[key] as TabLog | undefined;
  });
}

test('logs requests of a tab and names the rule behind each block', async ({ context, sw }) => {
  const page = await context.newPage();
  await serve(page, SITE, PAGE);
  await page.goto(SITE);
  await page.waitForLoadState('load');

  await expect
    .poll(async () => {
      const log = await readLog(sw);
      return log?.entries.find((e) => e.url.includes('doubleclick.net'))?.rule?.rulesetId ?? null;
    }, { timeout: 10_000 })
    .not.toBeNull();

  const log = (await readLog(sw))!;
  expect(log.pageUrl).toBe(SITE);
  const byHost = (h: string) => log.entries.find((e) => new URL(e.url).hostname.endsWith(h))!;

  // The page itself and first-party script load normally.
  expect(byHost('www.bbc.com').outcome).toBe('allowed');
  expect(log.entries.find((e) => e.url.endsWith('/app.js'))?.outcome).toBe('allowed');

  // doubleclick is blocked by a confirmed rule whose source filter is known.
  const ad = byHost('doubleclick.net');
  expect(ad.outcome).toBe('blocked');
  expect(ad.type).toBe('image');
  expect(ad.rule?.approximate).toBeUndefined();
  const sources = readJson<string[]>(`sources/${ad.rule!.rulesetId}.json`);
  const source = sources[ad.rule!.ruleId - 1]!;
  expect(source).toBeTruthy();
  expect(source.replace('{host}', ad.rule!.domain ?? '')).toMatch(/doubleclick/);

  // gtag.js is answered with a bundled surrogate.
  const gtag = byHost('googletagmanager.com');
  expect(gtag.outcome).toBe('redirected');
  expect(gtag.rule).toBeDefined();
});

test('a new page starts a new log, closing the tab clears it', async ({ context, sw }) => {
  const page = await context.newPage();
  await serve(page, SITE, PAGE);
  await page.goto(SITE);
  await expect.poll(async () => (await readLog(sw))?.entries.length ?? 0).toBeGreaterThan(2);

  const OTHER = 'https://www.bbc.com/velum-log-other';
  await page.unroute('**/*');
  await serve(page, OTHER, '<!doctype html><p>plain</p>');
  await page.goto(OTHER);
  await expect.poll(async () => (await readLog(sw))?.pageUrl).toBe(OTHER);
  const log = (await readLog(sw))!;
  expect(log.entries.every((e) => !e.url.includes('doubleclick'))).toBe(true);

  const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'https://www.bbc.com/*' }))[0]!.id!);
  await page.close();
  await expect
    .poll(() => sw.evaluate(async (id) => Object.keys(await chrome.storage.session.get(`log:${id}`)).length, tabId))
    .toBe(0);
});

test('the dashboard shows the tab timeline with the blocking filter', async ({ context, sw }) => {
  const page = await context.newPage();
  await serve(page, SITE, PAGE);
  await page.goto(SITE);
  await expect
    .poll(async () => (await readLog(sw))?.entries.find((e) => e.url.includes('doubleclick'))?.rule ?? null)
    .not.toBeNull();
  const { tabId, source } = await sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://www.bbc.com/*' });
    const key = `log:${tab!.id}`;
    const log = (await chrome.storage.session.get(key))[key] as TabLog;
    const rule = log.entries.find((e) => e.url.includes('doubleclick'))!.rule!;
    const sources = (await (await fetch(chrome.runtime.getURL(`/sources/${rule.rulesetId}.json`))).json()) as string[];
    return { tabId: tab!.id!, source: sources[rule.ruleId - 1]!.replace('{host}', rule.domain ?? '') };
  });

  const dash = await context.newPage();
  await dash.goto(`chrome-extension://${new URL(sw.url()).host}/dashboard.html#/logger?tab=${tabId}`);
  await dash.getByRole('radio', { name: 'Blocked' }).click();
  const row = dash.locator('[data-outcome="blocked"]', { hasText: 'doubleclick.net' });
  await row.getByRole('button').first().click();
  await expect(row.locator('code')).toHaveText(source);
  await expect(dash.locator('[data-outcome="allowed"]')).toHaveCount(0);
});

test('blocks are still counted and named after many pages', async ({ context, sw }) => {
  test.setTimeout(150_000);
  const page = await context.newPage();
  // More pages than the browser allows reads of the matched rules in 10 minutes.
  const PAGES = 25;
  for (let i = 0; i < PAGES; i++) {
    const url = `${SITE}?page=${i}`;
    await page.unroute('**/*');
    await serve(page, url, PAGE);
    await page.goto(url);
    await page.waitForTimeout(200);
  }
  await expect
    .poll(async () => (await readLog(sw))?.entries.find((e) => e.url.includes('doubleclick.net'))?.rule?.rulesetId ?? null, { timeout: 75_000 })
    .not.toBeNull();
  // Two on every page that was left: doubleclick blocked, gtag.js replaced.
  await expect
    .poll(() => sw.evaluate(async () => ((await chrome.storage.local.get('stats')).stats as { lifetimeBlocked: number }).lifetimeBlocked), { timeout: 10_000 })
    .toBe((PAGES - 1) * 2);
});
