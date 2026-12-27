/// <reference types="chrome" />
import type { BrowserContext, Page, Worker } from '@playwright/test';
import { expect, test } from './fixtures';
import { readJson } from './helpers';
import { CONSENT_RULESETS } from '../../src/lists/catalog';

// A OneTrust-style banner: “reject all” records the choice in a cookie and
// removes the banner, like the real SDK.
const ONETRUST = `<!doctype html><html><body>
  <h1>Consent test</h1>
  <div id="onetrust-consent-sdk">
    <div id="onetrust-banner-sdk" style="position:fixed;bottom:0;left:0;right:0;padding:24px;background:#fff">
      We use cookies.
      <button id="onetrust-accept-btn-handler">Accept all</button>
      <button id="onetrust-reject-all-handler">Reject all</button>
    </div>
  </div>
  <script>
    window.__choice = null;
    const done = (choice) => {
      window.__choice = choice;
      document.cookie = 'OptanonAlertBoxClosed=' + choice;
      document.getElementById('onetrust-banner-sdk').remove();
    };
    document.getElementById('onetrust-accept-btn-handler').onclick = () => done('accepted');
    document.getElementById('onetrust-reject-all-handler').onclick = () => done('rejected');
  </script>
</body></html>`;

// A Didomi banner without a “disagree” button: the rule then calls the
// platform's own API in the page, through a predefined snippet.
const DIDOMI = `<!doctype html><html><body>
  <h1>Consent test</h1>
  <div id="didomi-host">
    <div id="didomi-popup" style="position:fixed;inset:0;padding:24px;background:#fff">
      We and our partners use cookies.
      <button id="didomi-notice-agree-button">Agree</button>
    </div>
  </div>
  <script>
    window.__choice = null;
    window.Didomi = {
      setUserAgreeToAll() { window.__choice = 'accepted'; },
      setUserDisagreeToAll() {
        window.__choice = 'rejected';
        document.getElementById('didomi-popup').remove();
      },
      getCurrentUserStatus() {
        return { purposes: { cookies: { enabled: window.__choice !== 'rejected' } } };
      },
    };
    document.getElementById('didomi-notice-agree-button').onclick = () => window.Didomi.setUserAgreeToAll();
  </script>
</body></html>`;

async function serve(page: Page, pages: Record<string, string>) {
  await page.route('**/*', (route) => {
    const body = pages[route.request().url()];
    return body !== undefined ? route.fulfill({ contentType: 'text/html', body }) : route.fulfill({ status: 200, body: '' });
  });
}

const choice = (page: Page) => page.evaluate(() => (window as { __choice?: string | null }).__choice ?? null);

async function setSites(sw: Worker, sites: object, settings: object = {}) {
  await sw.evaluate(([s, g]) => chrome.storage.local.set({ sites: s, settings: g }), [sites, settings] as const);
}

test('rejects cookies on a consent-platform banner, then the banner is gone', async ({ context, sw }) => {
  const page = await context.newPage();
  const url = 'https://shop.velum-consent.test/';
  await serve(page, { [url]: ONETRUST });
  await page.goto(url);

  await expect.poll(() => choice(page), { timeout: 15_000 }).toBe('rejected');
  await expect(page.locator('#onetrust-banner-sdk')).toHaveCount(0);
  expect(await page.evaluate(() => document.cookie)).toContain('OptanonAlertBoxClosed=rejected');
  void sw;
});

test('uses the consent platform API when there is no reject button', async ({ context, sw }) => {
  const page = await context.newPage();
  const url = 'https://news.velum-consent.test/';
  await serve(page, { [url]: DIDOMI });
  await page.goto(url);

  await expect.poll(() => choice(page), { timeout: 15_000 }).toBe('rejected');
  await expect(page.locator('#didomi-popup')).toHaveCount(0);
  void sw;
});

test('leaves paused sites, sites with it off, and everything alone when switched off', async ({ context, sw }) => {
  const paused = 'https://paused.velum-consent.test/';
  const off = 'https://off.velum-consent.test/';
  const on = 'https://on.velum-consent.test/';
  await setSites(sw, {
    'paused.velum-consent.test': { enabled: false },
    'off.velum-consent.test': { enabled: true, autoReject: false },
  });
  // Wait for the pause to reach the DNR rules, which means the background saw the change.
  await expect
    .poll(() => sw.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).some((r) => r.id === 1)))
    .toBe(true);

  const page = await context.newPage();
  await serve(page, { [paused]: ONETRUST, [off]: ONETRUST, [on]: ONETRUST });

  for (const url of [paused, off]) {
    await page.goto(url);
    await page.waitForTimeout(4_000);
    expect(await choice(page), url).toBeNull();
  }
  // On a paused site element hiding is off too: the banner stays on screen.
  await page.goto(paused);
  await expect(page.locator('#onetrust-banner-sdk')).toBeVisible();

  // Still on elsewhere…
  await page.goto(on);
  await expect.poll(() => choice(page), { timeout: 15_000 }).toBe('rejected');

  // …until the global switch is turned off.
  await setSites(sw, {}, { autoReject: false });
  await expect
    .poll(() => sw.evaluate(async () => ((await chrome.storage.local.get('settings')).settings as { autoReject?: boolean })?.autoReject))
    .toBe(false);
  await page.goto(on);
  await page.waitForTimeout(4_000);
  expect(await choice(page)).toBeNull();
});

/** Hosts of the cookie-notice list with exactly the given kind of site-specific selector. */
function cookieListHosts(test: (selectors: string[]) => boolean): string[] {
  const map = readJson<Record<string, string[]>>(`cosmetic/${CONSENT_RULESETS[0]}.json`);
  return Object.entries(map)
    .filter(([host, sel]) => !host.includes('*') && host.includes('.') && test(sel))
    .map(([host]) => host);
}

test('rejects first, then applies the cookie-notice hiding held back for the site', async ({ context, sw }) => {
  // A site whose cookie-notice filter hides the OneTrust banner: hidden at
  // once, auto-reject could not see it to answer it.
  const [oneTrustHost] = cookieListHosts((sel) => sel.includes('#onetrust-banner-sdk'));
  // A site whose filter hides a plain element by id: still hidden once auto-reject settles.
  const plain = cookieListHosts((sel) => sel.length === 1 && /^#[a-z][\w-]*$/i.test(sel[0]!))[0];
  test.skip(!oneTrustHost || !plain, 'the cookie-notice list has no suitable site filters');
  const plainId = readJson<Record<string, string[]>>(`cosmetic/${CONSENT_RULESETS[0]}.json`)[plain!]![0]!.slice(1);

  const page = await context.newPage();
  const otUrl = `https://${oneTrustHost}/velum-consent-test`;
  const plainUrl = `https://${plain}/velum-consent-test`;
  await serve(page, {
    [otUrl]: ONETRUST,
    [plainUrl]: `<!doctype html><html><body><h1>Plain</h1><div id="${plainId}">Cookie notice</div></body></html>`,
  });

  await page.goto(otUrl);
  await expect.poll(() => choice(page), { timeout: 15_000 }).toBe('rejected');
  await expect(page.locator('#onetrust-banner-sdk')).toHaveCount(0);

  await page.goto(plainUrl);
  await expect(page.locator(`#${plainId}`)).toBeHidden({ timeout: 10_000 });

  // With auto-reject off for the site, its banner is left to the user: not answered, not hidden.
  await setSites(sw, { [oneTrustHost!]: { enabled: true, autoReject: false } });
  await expect
    .poll(() => sw.evaluate(async () => Object.keys(((await chrome.storage.local.get('sites')).sites as object) ?? {})))
    .toEqual([oneTrustHost]);
  await page.goto(otUrl);
  await page.waitForTimeout(3_000);
  await expect(page.locator('#onetrust-banner-sdk')).toBeVisible();
  expect(await choice(page)).toBeNull();
});

test('the popup leaves the banner of one site, or of its parent, to the user', async ({ context, sw }) => {
  const url = 'https://www.velum-consent.test/';
  const page = await context.newPage();
  await serve(page, { [url]: ONETRUST });
  await page.goto(url);
  await expect.poll(() => choice(page), { timeout: 15_000 }).toBe('rejected');

  const tab = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: `${u}*` }))[0], url);
  const popup = await context.newPage();
  await popup.addInitScript((t) => {
    const query = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = ((q: chrome.tabs.QueryInfo) => (q.active ? Promise.resolve([t]) : query(q))) as typeof chrome.tabs.query;
  }, tab);
  await popup.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`);
  const tile = popup.getByRole('button', { name: /Cookie banners/ });
  await expect(tile).toHaveAttribute('aria-pressed', 'true');
  await tile.click();
  await expect(tile).toContainText('Shown on www.velum-consent.test');
  await expect(tile).toHaveAttribute('aria-pressed', 'false');
  await expect(popup.getByRole('button', { name: 'Reload' })).toBeVisible();
  const stored = () =>
    sw.evaluate(async () => {
      const { sites, settings } = await chrome.storage.local.get(['sites', 'settings']);
      return { sites, autoReject: (settings as { autoReject?: boolean } | undefined)?.autoReject ?? true };
    });
  // Only this site: the switch for every site stays on.
  expect(await stored()).toMatchObject({ sites: { 'www.velum-consent.test': { autoReject: false } }, autoReject: true });
  await page.goto(url);
  await page.waitForTimeout(3_000);
  expect(await choice(page)).toBeNull();
  await expect(page.locator('#onetrust-banner-sdk')).toBeVisible();

  // Set on the parent domain, it is shown and lifted there.
  await setSites(sw, { 'velum-consent.test': { enabled: true, autoReject: false } });
  await popup.reload();
  await expect(tile).toContainText('Shown on velum-consent.test');
  await tile.click();
  await expect(tile).toHaveAttribute('aria-pressed', 'true');
  await page.goto(url);
  await expect.poll(() => choice(page), { timeout: 15_000 }).toBe('rejected');
});

/** Opens “On this page” of the request log for the tab at `url`. */
async function openPageView(context: BrowserContext, sw: Worker, url: string): Promise<Page> {
  const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: `${u}*` }))[0]!.id!, url);
  const dash = await context.newPage();
  await dash.goto(`chrome-extension://${new URL(sw.url()).host}/dashboard.html#/logger?tab=${tabId}`);
  await dash.getByRole('radio', { name: 'On this page' }).click();
  return dash;
}

test('the request log says what happened to the banner, live, and can turn rejection off for the site', async ({ context, sw }) => {
  const url = 'https://log.velum-consent.test/';
  const page = await context.newPage();
  // First a page without a banner.
  await serve(page, { [url]: '<!doctype html><h1>Plain</h1>', [`${url}banner`]: ONETRUST });
  await page.goto(url);
  const dash = await openPageView(context, sw, url);
  const banners = dash.getByRole('region', { name: 'Cookie banners' });
  await expect(banners).toContainText('No cookie banner found so far');

  // The open view follows the tab without a new scan.
  await page.goto(`${url}banner`);
  await expect(banners.locator('[data-consent="rejected"]')).toContainText('OneTrust', { timeout: 15_000 });
  expect(await choice(page)).toBe('rejected');

  await banners.getByRole('button', { name: 'Stop rejecting on log.velum-consent.test' }).click();
  await expect(banners).toContainText('Automatic rejection is off on log.velum-consent.test');
  const stored = () => sw.evaluate(async () => (await chrome.storage.local.get('sites')).sites);
  expect(await stored()).toEqual({ 'log.velum-consent.test': { enabled: true, autoReject: false } });

  // The record goes with the page.
  await page.goto(url);
  await expect(banners.locator('[data-consent]')).toHaveCount(0);
  await banners.getByRole('button', { name: 'Turn on again' }).click();
  await expect(banners).toContainText('No cookie banner found so far');
  expect(await stored()).toEqual({});
});

test('the request log tells a platform without a banner from a rejection', async ({ context, sw }) => {
  const url = 'https://quiet.velum-consent.test/';
  const page = await context.newPage();
  await serve(page, { [url]: ONETRUST.replace('position:fixed;', 'display:none;position:fixed;') });
  await page.goto(url);
  const dash = await openPageView(context, sw, url);
  const row = dash.getByRole('region', { name: 'Cookie banners' }).locator('[data-consent]');
  await expect(row).toHaveAttribute('data-consent', 'present', { timeout: 15_000 });
  await expect(row).toContainText('No banner shown');
  expect(await choice(page)).toBeNull();
});
