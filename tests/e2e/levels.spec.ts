/// <reference types="chrome" />
import type { Page, Worker } from '@playwright/test';
import { expect, test } from './fixtures';

const SITE = 'https://www.bbc.com/velum-levels-test';
const FONT = 'https://fonts.velum-cdn.test/inter.woff2';
const FRAME = 'https://widgets.velum-cdn.test/frame.html';
const LIB = 'https://cdn.velum-lib.test/lib.js';
const OWN = 'https://www.bbc.com/app.js';
const AD = 'https://securepubads.g.doubleclick.net/pagead/ad.gif';

const PAGE = `<!doctype html><html><head><style>
  @font-face { font-family: Velum; src: url(${FONT}); }
  h1 { font-family: Velum, sans-serif; }
</style></head><body>
  <h1>Levels test</h1>
  <div class="sponsored-ad" id="generic-ad">generic ad</div>
  <iframe src="${FRAME}"></iframe>
  <script src="${LIB}"></script>
  <script src="${OWN}"></script>
  <img src="${AD}">
</body></html>`;

/** Loads the page and returns which test resources reached the network. */
async function load(page: Page) {
  const hits = new Set<string>();
  await page.unroute('**/*');
  await page.route('**/*', (route) => {
    const url = route.request().url();
    hits.add(url);
    if (url === SITE) return route.fulfill({ contentType: 'text/html', body: PAGE });
    return route.fulfill({ status: 200, body: '' });
  });
  await page.goto(SITE);
  await page.waitForLoadState('load');
  await page.evaluate(() => document.fonts.ready);
  // Generic hiding is applied once the page reports its classes; give it a moment.
  const hidden = await page
    .waitForFunction(() => getComputedStyle(document.querySelector('#generic-ad')!).display === 'none', null, { timeout: 1500 })
    .then(() => true, () => false);
  return { font: hits.has(FONT), frame: hits.has(FRAME), lib: hits.has(LIB), own: hits.has(OWN), ad: hits.has(AD), hidden };
}

async function setSite(sw: Worker, site: object, settings: object = {}) {
  await sw.evaluate(([s, g]) => chrome.storage.local.set({ sites: { 'www.bbc.com': s }, settings: g }), [site, settings] as const);
}

const levelRuleIds = (sw: Worker) =>
  sw.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.id).filter((id) => id === 2 || id === 3));

test('levels add third-party blocks and Relaxed leaves the page untouched', async ({ context, sw }) => {
  const page = await context.newPage();

  // Balanced (default): list blocks and element hiding only.
  expect(await load(page)).toEqual({ font: true, frame: true, lib: true, own: true, ad: false, hidden: true });

  await setSite(sw, { enabled: true, profile: 'strict' });
  await expect.poll(() => levelRuleIds(sw)).toEqual([2]);
  expect(await load(page)).toEqual({ font: false, frame: false, lib: true, own: true, ad: false, hidden: true });

  await setSite(sw, { enabled: true, profile: 'lockdown' });
  await expect.poll(() => levelRuleIds(sw)).toEqual([2, 3]);
  expect(await load(page)).toEqual({ font: false, frame: false, lib: false, own: true, ad: false, hidden: true });

  // Relaxed: network blocking stays, nothing on the page changes.
  await setSite(sw, { enabled: true, profile: 'relaxed' });
  await expect.poll(() => levelRuleIds(sw)).toEqual([]);
  await expect
    .poll(() => sw.evaluate(async () => {
      const [generic] = await chrome.scripting.getRegisteredContentScripts({ ids: ['velum-generic-cosmetics'] });
      return generic?.excludeMatches?.includes('*://www.bbc.com/*') ?? false;
    }))
    .toBe(true);
  expect(await load(page)).toEqual({ font: true, frame: true, lib: true, own: true, ad: false, hidden: false });
});

test('a default level applies everywhere, and a site exception still wins', async ({ context, sw }) => {
  await setSite(sw, { enabled: true, allow: ['fonts.velum-cdn.test'] }, { defaultProfile: 'strict' });
  await expect
    .poll(() => sw.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.id).filter((id) => id < 4 || (id >= 1000 && id < 30_000) || id >= 100_000).sort((a, b) => a - b)))
    .toEqual([2, 100_000]);
  const page = await context.newPage();
  expect(await load(page)).toMatchObject({ font: true, frame: false, lib: true });

  // The request log names the level behind the block.
  await expect
    .poll(() => sw.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'https://www.bbc.com/*' });
      const log = (await chrome.storage.session.get(`log:${tab!.id}`))[`log:${tab!.id}`] as { entries: { url: string; rule?: { rulesetId: string; ruleId: number } }[] } | undefined;
      return log?.entries.find((e) => e.url.includes('widgets.velum-cdn.test'))?.rule ?? null;
    }))
    .toMatchObject({ rulesetId: '_dynamic', ruleId: 2 });
});

/** Loads a page at `pageUrl` that frames `frames`, and returns which frames reached the network. */
async function loadFrames(page: Page, pageUrl: string, frames: string[]) {
  const hits = new Set<string>();
  await page.unroute('**/*');
  await page.route('**/*', (route) => {
    const url = route.request().url();
    hits.add(url);
    if (url === pageUrl) return route.fulfill({ contentType: 'text/html', body: frames.map((f) => `<iframe src="${f}"></iframe>`).join('') });
    return route.fulfill({ contentType: 'text/html', body: '<p>frame</p>' });
  });
  await page.goto(pageUrl);
  await page.waitForLoadState('load');
  return frames.map((f) => hits.has(f));
}

test('local apps frame each other at Strict, and leave the machine only through the level', async ({ context, sw }) => {
  await setSite(sw, { enabled: true }, { defaultProfile: 'strict' });
  // Chromium takes the loopback rule, `[::1]` included.
  await expect
    .poll(() => sw.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.id).filter((id) => id === 2 || id === 5)))
    .toEqual([2, 5]);
  const page = await context.newPage();
  expect(await loadFrames(page, 'http://127.0.0.1:8123/', ['http://127.0.0.2:8124/app.html', 'http://app.localhost:8125/', FRAME])).toEqual([
    true,
    true,
    false,
  ]);
  expect(await loadFrames(page, 'http://[::1]:8123/', ['http://localhost:8126/'])).toEqual([true]);
  // A public page cannot frame a local app.
  expect(await loadFrames(page, SITE, ['http://127.0.0.1:8127/'])).toEqual([false]);
});

test('level exceptions let a host through on one site or everywhere, and lists still apply', async ({ context, sw }) => {
  await setSite(sw, { enabled: true, profile: 'lockdown', levelAllow: ['widgets.velum-cdn.test', 'securepubads.g.doubleclick.net'] });
  await expect
    .poll(() => sw.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.id).filter((id) => id >= 100 && id < 1000)))
    .toEqual([100, 550]);
  const page = await context.newPage();
  expect(await load(page)).toEqual({ font: false, frame: true, lib: false, own: true, ad: false, hidden: true });

  await setSite(sw, { enabled: true, profile: 'lockdown' }, { levelAllow: ['cdn.velum-lib.test'] });
  await expect
    .poll(() => sw.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).find((r) => r.id === 3)?.condition.excludedRequestDomains ?? []))
    .toEqual(['cdn.velum-lib.test', 'challenges.cloudflare.com']);
  expect(await load(page)).toEqual({ font: false, frame: false, lib: true, own: true, ad: false, hidden: true });
});

test('Cloudflare’s check loads at Lockdown, other third-party frames and scripts do not', async ({ context, sw }) => {
  const check = ['https://challenges.cloudflare.com/turnstile/v0/api.js', 'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/g/turnstile/x'];
  await setSite(sw, { enabled: true, profile: 'lockdown' });
  await expect.poll(() => levelRuleIds(sw)).toEqual([2, 3]);
  const page = await context.newPage();
  const hits = new Set<string>();
  await page.route('**/*', (route) => {
    const url = route.request().url();
    hits.add(url);
    const body = url === SITE ? `<script src="${check[0]}"></script><iframe src="${check[1]}"></iframe><script src="${LIB}"></script><iframe src="${FRAME}"></iframe>` : '';
    return route.fulfill({ contentType: url === check[0] || url === LIB ? 'text/javascript' : 'text/html', body });
  });
  await page.goto(SITE);
  await page.waitForLoadState('load');
  expect([...check, LIB, FRAME].map((u) => hits.has(u))).toEqual([true, true, false, false]);
});
