/// <reference types="chrome" />
import type { Worker } from '@playwright/test';
import { expect, test } from './fixtures';
import type { BreakageState } from '../../src/engine/breakage-core';

const SITE = 'https://www.bbc.com/velum-breakage-test';
// Blocked by the ad lists' host rule, so the page's call into it fails.
const SCRIPT = 'https://securepubads.g.doubleclick.net/pagead/velum-widget.js';
const PAGE = `<!doctype html><html><body>
  <h1>Breakage test</h1>
  <script src="${SCRIPT}"></script>
  <script>setTimeout(() => velumWidget.init(), 0);</script>
  <script>setTimeout(() => { throw new Error('unrelated'); }, 0);</script>
</body></html>`;

const hintOf = (sw: Worker, tabId: number) =>
  sw.evaluate(
    async (id) => (await chrome.storage.session.get(`hint:${id}`))[`hint:${id}`] as BreakageState | undefined,
    tabId,
  );

test('counts reloads and missing-script errors without exposing anything to the page', async ({ context, sw }) => {
  const page = await context.newPage();
  let scriptRequests = 0;
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url === SITE) return route.fulfill({ contentType: 'text/html', body: PAGE });
    if (url === SCRIPT) scriptRequests++;
    return route.fulfill({ status: 200, body: '' });
  });
  await page.goto(SITE);
  await page.waitForLoadState('load');
  expect(scriptRequests).toBe(0);
  const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'https://www.bbc.com/*' }))[0]!.id!);

  await expect.poll(async () => (await hintOf(sw, tabId))?.missing).toBe(1);
  expect(await hintOf(sw, tabId)).toMatchObject({ host: 'www.bbc.com', errors: 2, missing: 1, reloads: [] });
  // The probe keeps nothing on the page's window.
  expect(await page.evaluate(() => Object.getOwnPropertyNames(window).filter((k) => /velum/i.test(k)))).toEqual([]);

  // Reloads accumulate; error counts belong to the current page.
  await page.reload();
  await page.reload();
  await expect.poll(async () => (await hintOf(sw, tabId))?.reloads.length).toBe(2);
  await expect.poll(async () => (await hintOf(sw, tabId))?.missing).toBe(1);

  // The popup suggests “Fix this site” for the tab. Opened as a page, it would
  // see itself as the active tab, so it is pointed at the test tab instead.
  const ui = await context.newPage();
  await ui.addInitScript(
    ([id, url]) => {
      chrome.tabs.query = (async () => [{ id, url }]) as unknown as typeof chrome.tabs.query;
    },
    [tabId, SITE] as const,
  );
  await ui.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`);
  const hint = ui.locator('section', { hasText: 'Is this page not working?' });
  await expect(hint).toContainText('You reloaded it 2 times');
  await expect(hint).toContainText('It reported 2 script errors after Velum blocked one of its scripts');

  // A page cannot dismiss the hint; “Not now” in the popup does, for this site in this tab.
  await page.evaluate(() => window.postMessage({ type: 'breakage:clear', dismiss: true }, '*'));
  expect((await hintOf(sw, tabId))?.dismissed).toBeUndefined();
  await ui.getByRole('button', { name: 'Not now' }).click();
  await expect(ui.getByText('Is this page not working?')).toHaveCount(0);
  await expect.poll(async () => (await hintOf(sw, tabId))?.dismissed).toBe(true);
  expect((await hintOf(sw, tabId))?.reloads).toEqual([]);
});

test('does not probe paused sites or when the hint is off', async ({ context, sw }) => {
  await sw.evaluate(() => chrome.storage.local.set({ sites: { 'www.bbc.com': { enabled: false } } }));
  await expect
    .poll(() =>
      sw.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts({ ids: ['velum-breakage-probe'] }))[0]?.excludeMatches ?? []),
    )
    .toContainEqual(expect.stringContaining('www.bbc.com'));
  const page = await context.newPage();
  await page.route('**/*', (route) =>
    route.request().url() === SITE
      ? route.fulfill({ contentType: 'text/html', body: PAGE })
      : route.fulfill({ status: 200, body: '' }),
  );
  await page.goto(SITE);
  await page.waitForLoadState('load');
  const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'https://www.bbc.com/*' }))[0]!.id!);
  await page.waitForTimeout(800);
  expect((await hintOf(sw, tabId))?.errors).toBe(0);

  await sw.evaluate(() => chrome.storage.local.set({ sites: {}, settings: { breakageHint: false } }));
  await expect
    .poll(() => sw.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts({ ids: ['velum-breakage-probe'] })).length))
    .toBe(0);
  await page.reload();
  await page.waitForLoadState('load');
  await page.waitForTimeout(800);
  expect(await hintOf(sw, tabId)).toBeUndefined();
});
