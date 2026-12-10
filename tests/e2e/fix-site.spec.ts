/// <reference types="chrome" />
import type { Page, Worker } from '@playwright/test';
import { expect, test } from './fixtures';
import type { FixState } from '../../src/engine/fix-core';

const SITE = 'https://www.bbc.com/velum-fix-test';
const AD = 'https://securepubads.g.doubleclick.net/pagead/ad.gif';
const PAGE = `<!doctype html><html><body>
  <h1>Fix test</h1>
  <div class="sponsored-ad" id="generic-ad">generic ad</div>
  <img src="${AD}">
  <script src="https://www.googletagmanager.com/gtag/js?id=G-TEST"></script>
</body></html>`;

/**
 * The test page "works" only when its doubleclick request goes through, as if
 * the site needed it. Requests Velum blocks never reach the route handler.
 */
async function openSite(page: Page) {
  const seen = { ad: 0 };
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url === SITE) return route.fulfill({ contentType: 'text/html', body: PAGE });
    if (url === AD) seen.ad++;
    return route.fulfill({ status: 200, body: '' });
  });
  await page.goto(SITE);
  await page.waitForLoadState('load');
  return seen;
}

async function tabIdOf(sw: Worker) {
  return sw.evaluate(async () => (await chrome.tabs.query({ url: 'https://www.bbc.com/*' }))[0]!.id!);
}

test('bisects to the blocked host the page needs and keeps a scoped exception', async ({ context, sw }) => {
  const page = await context.newPage();
  const seen = await openSite(page);
  expect(seen.ad).toBe(0);
  const tabId = await tabIdOf(sw);
  // The request log must know the blocked hosts before the flow starts.
  await expect
    .poll(() => sw.evaluate(async (id) => {
      const log = (await chrome.storage.session.get(`log:${id}`))[`log:${id}`] as { entries: { url: string; outcome: string }[] } | undefined;
      return log?.entries.some((e) => e.url.includes('doubleclick') && e.outcome === 'blocked') ?? false;
    }, tabId))
    .toBe(true);

  // Drive the flow from an extension page, as the popup does.
  const ui = await context.newPage();
  await ui.goto(`chrome-extension://${new URL(sw.url()).host}/dashboard.html#/sites`);
  const send = async (msg: object): Promise<FixState | null> => {
    seen.ad = 0;
    const loaded = page.waitForEvent('load');
    const res = await ui.evaluate((m) => chrome.runtime.sendMessage(m), msg) as { ok: boolean; state: FixState | null };
    expect(res.ok).toBe(true);
    if (res.state && res.state.phase !== 'found') await loaded;
    return res.state;
  };

  let state = await send({ type: 'fix:start', tabId });
  expect(state!.phase).toBe('baseline');
  expect(state!.suspects[0]).toMatchObject({ kind: 'requests', host: 'securepubads.g.doubleclick.net' });
  // Baseline: everything off on this tab, so the ad request goes through and generic hiding is off.
  expect(seen.ad).toBe(1);
  await expect.poll(() => page.locator('#generic-ad').evaluate((el) => getComputedStyle(el).display)).toBe('block');

  for (let i = 0; i < 6 && state && ['baseline', 'bisect', 'confirm'].includes(state.phase); i++) {
    state = await send({ type: 'fix:answer', tabId, works: seen.ad > 0 });
  }
  expect(state!.phase).toBe('found');
  expect(state!.suspects[state!.culprit!]).toMatchObject({ host: 'securepubads.g.doubleclick.net' });

  // The report page names the filters that blocked the host, from the tab's request log.
  const culprit = state!.suspects[state!.culprit!] as { host: string; rulesets: string[] };
  const params = new URLSearchParams({ kind: 'breakage', page: SITE, lists: culprit.rulesets.join(','), part: 'requests', host: culprit.host, tab: String(tabId) });
  const report = await context.newPage();
  await report.goto(`chrome-extension://${new URL(sw.url()).host}/dashboard.html#/report?${params}`);
  await expect(report.getByRole('heading', { name: 'Report a broken site' })).toBeVisible();
  await expect(report.locator('pre').last()).toContainText('blocking requests to `securepubads.g.doubleclick.net`');
  await expect(report.getByText('Filters involved', { exact: true })).toBeVisible();
  await expect(report.locator('pre').first()).toContainText('doubleclick');
  await report.close();

  const done = await ui.evaluate((m) => chrome.runtime.sendMessage(m), { type: 'fix:keep', tabId });
  expect(done).toEqual({ ok: true, state: null });

  // A permanent, scoped exception replaces the tab-scoped test rule.
  await expect
    .poll(() => sw.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.condition)))
    .toContainEqual(expect.objectContaining({ requestDomains: ['securepubads.g.doubleclick.net'], initiatorDomains: ['www.bbc.com'] }));
  expect(await sw.evaluate(() => chrome.declarativeNetRequest.getSessionRules())).toEqual([]);
  expect(await sw.evaluate(async () => (await chrome.storage.local.get('sites')).sites)).toEqual({
    'www.bbc.com': { enabled: true, allow: ['securepubads.g.doubleclick.net'] },
  });

  // The site keeps working; element hiding is back; other blocks still apply.
  seen.ad = 0;
  await page.reload();
  await page.waitForLoadState('load');
  expect(seen.ad).toBe(1);
  await expect.poll(() => page.locator('#generic-ad').evaluate((el) => getComputedStyle(el).display)).toBe('none');
});

test('cancelling restores protection and leaves no exception', async ({ context, sw }) => {
  const page = await context.newPage();
  const seen = await openSite(page);
  const tabId = await tabIdOf(sw);
  const ui = await context.newPage();
  await ui.goto(`chrome-extension://${new URL(sw.url()).host}/dashboard.html#/sites`);

  let loaded = page.waitForEvent('load');
  await ui.evaluate((m) => chrome.runtime.sendMessage(m), { type: 'fix:start', tabId });
  await loaded;
  expect(await sw.evaluate(() => chrome.declarativeNetRequest.getSessionRules())).toHaveLength(1);

  seen.ad = 0;
  loaded = page.waitForEvent('load');
  await ui.evaluate((m) => chrome.runtime.sendMessage(m), { type: 'fix:cancel', tabId });
  await loaded;
  expect(seen.ad).toBe(0);
  expect(await sw.evaluate(() => chrome.declarativeNetRequest.getSessionRules())).toEqual([]);
  expect(await sw.evaluate(async () => (await chrome.storage.local.get('sites')).sites ?? {})).toEqual({});
  expect(await sw.evaluate(async (id) => Object.keys(await chrome.storage.session.get(`fix:${id}`)), tabId)).toEqual([]);
});
