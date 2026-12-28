/// <reference types="chrome" />
// A real local server: request headers set by the extension (DNR) are not
// visible to Playwright's request interception, which runs before them.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Request, Worker } from '@playwright/test';
import { expect, test } from './fixtures';

const HOST = 'shop.velum-local.test';
let server: Server;
let site: string;
const seen: { path: string; gpc: string | undefined }[] = [];

test.beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push({ path: req.url ?? '', gpc: req.headers['sec-gpc'] as string | undefined });
    res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>shop</title>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  site = `http://${HOST}:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const privacyRuleIds = (sw: Worker) =>
  sw.evaluate(async () =>
    (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.id).filter((id) => id === 4 || (id >= 10 && id < 50)),
  );

const gpcProperty = () => (navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl;

test('clean links and Global Privacy Control are on by default and off on paused sites', async ({ context, sw }) => {
  await expect.poll(() => privacyRuleIds(sw)).toContain(4);
  // Chrome checks every regex rule when it is added; they must all be accepted.
  expect((await privacyRuleIds(sw)).filter((id) => id >= 10).length).toBeGreaterThan(1);

  const page = await context.newPage();
  await page.goto(`${site}/item?utm_source=news&id=7&fbclid=abc`);
  expect(page.url()).toBe(`${site}/item?id=7`);
  expect(seen.at(-1)).toEqual({ path: '/item?id=7', gpc: '1' });
  expect(await page.evaluate(gpcProperty)).toBe(true);

  // A URL without tracking parameters is not redirected.
  await page.goto(`${site}/item?id=7&xutm_source=1`);
  expect(page.url()).toBe(`${site}/item?id=7&xutm_source=1`);

  // Paused site: no cleaning, no signal.
  await sw.evaluate((host) => chrome.storage.local.set({ sites: { [host]: { enabled: false } } }), HOST);
  await expect
    .poll(() => sw.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts({ ids: ['velum-gpc'] }))[0]?.excludeMatches ?? []))
    .toContain(`*://${HOST}/*`);
  await page.goto(`${site}/item?utm_source=news`);
  expect(page.url()).toBe(`${site}/item?utm_source=news`);
  expect(seen.at(-1)).toEqual({ path: '/item?utm_source=news', gpc: undefined });
  expect(await page.evaluate(gpcProperty)).toBeUndefined();
});

test('the settings switches turn each feature off', async ({ context, sw }) => {
  const id = new URL(sw.url()).host;
  const dash = await context.newPage();
  await dash.goto(`chrome-extension://${id}/dashboard.html#/settings`);
  await dash.getByRole('switch', { name: 'Clean links' }).click();
  await expect.poll(() => privacyRuleIds(sw).then((ids) => ids.some((id) => id >= 10 && id < 30))).toBe(false);
  await dash.getByRole('switch', { name: 'Skip tracking redirects' }).click();
  await expect.poll(() => privacyRuleIds(sw)).toEqual([4]);
  await dash.getByRole('switch', { name: 'Send Global Privacy Control' }).click();
  await expect.poll(() => privacyRuleIds(sw)).toEqual([]);
  await expect
    .poll(() => sw.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts({ ids: ['velum-gpc'] })).length))
    .toBe(0);

  const page = await context.newPage();
  await page.goto(`${site}/?utm_source=news`);
  expect(page.url()).toBe(`${site}/?utm_source=news`);
  expect(seen.at(-1)).toEqual({ path: '/?utm_source=news', gpc: undefined });
  expect(await page.evaluate(gpcProperty)).toBeUndefined();
});

test('tracking redirects and AMP addresses go straight to the destination', async ({ context, sw }) => {
  await expect.poll(() => privacyRuleIds(sw).then((ids) => ids.filter((id) => id >= 30).length)).toBeGreaterThan(10);
  const dest = `${site}/story?id=7&ref=a`;
  const page = await context.newPage();
  // Requests to redirectors and AMP caches, each with where the browser sent it instead.
  const unwrapped: Request[] = [];
  page.on('request', (r) => {
    if (!r.url().startsWith(site) && !r.url().includes('-extension://') && !r.url().startsWith(`https://${HOST}/`))
      unwrapped.push(r);
  });

  for (const url of [
    `https://www.google.com/url?sa=t&q=${encodeURIComponent(dest)}&ved=x`,
    `https://l.facebook.com/l.php?u=${encodeURIComponent(dest)}&h=AT0`,
    `https://www.bing.com/ck/a?!&&p=x&u=a1${Buffer.from(dest).toString('base64url')}&ntb=1`,
  ]) {
    seen.length = 0;
    await page.goto(url);
    await expect(page).toHaveURL(dest);
    expect(seen.map((s) => s.path)).toContain('/story?id=7&ref=a');
  }
  // Neither the redirector nor the unwrap page stays in history.
  await page.goBack();
  await expect(page).toHaveURL(dest);

  // AMP: straight to the publisher's https address (no https server here, so watch the request).
  const amp = page.waitForRequest((r) => r.url() === `https://${HOST}/amp/story`);
  void page.goto(`https://shop-velum-local-test.cdn.ampproject.org/c/s/${HOST}/amp/story`).catch(() => {});
  await amp;
  // Each was redirected inside the browser, before any request left it.
  expect(unwrapped).toHaveLength(4);
  const to = unwrapped.map((r) => r.redirectedTo()?.url());
  for (const url of to.slice(0, 3)) expect(url).toMatch(/^chrome-extension:\/\/[^/]+\/unwrap\.html(?:#.*)?$/);
  expect(to[3]).toBe(`https://${HOST}/amp/story`);

  // A matched redirector whose destination cannot be decoded stops on Velum's page.
  const broken = await context.newPage();
  const long = `https://www.bing.com/ck/a?p=${'x'.repeat(3000)}&u=a1aHR0c%25%25&ntb=1`;
  await broken.goto(long);
  await expect(broken.getByRole('heading', { name: 'This link could not be unwrapped' })).toBeVisible();
  // “Continue anyway” opens it as it is.
  await context.route('https://www.bing.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<title>bing</title>' }));
  await broken.getByRole('button', { name: 'Continue anyway' }).click();
  await expect(broken).toHaveURL(long);
});

test('link-click pings are blocked by default and WebRTC is limited on request', async ({ context, sw }) => {
  const hyperlinkAuditing = () =>
    sw.evaluate(async () => (await chrome.privacy.websites.hyperlinkAuditingEnabled.get({})) as { value: boolean; levelOfControl: string });
  const webrtcPolicy = () => sw.evaluate(async () => (await chrome.privacy.network.webRTCIPHandlingPolicy.get({})).value);
  await expect.poll(hyperlinkAuditing).toEqual({ value: false, levelOfControl: 'controlled_by_this_extension' });
  expect(await webrtcPolicy()).toBe('default');

  const clickPingLink = async () => {
    const page = await context.newPage();
    await page.goto(`${site}/links`);
    await page.setContent(`<a href="${site}/target" ping="${site}/ping">go</a>`);
    await Promise.all([page.waitForURL(`${site}/target`), page.click('a')]);
    // A ping is sent alongside the navigation; give it time to arrive.
    await page.goto(`${site}/after`);
    await page.close();
  };
  seen.length = 0;
  await clickPingLink();
  expect(seen.map((s) => s.path)).toContain('/target');
  expect(seen.map((s) => s.path)).not.toContain('/ping');

  const id = new URL(sw.url()).host;
  const dash = await context.newPage();
  await dash.goto(`chrome-extension://${id}/dashboard.html#/settings`);
  await dash.getByRole('switch', { name: 'Keep WebRTC behind your proxy' }).click();
  await expect.poll(webrtcPolicy).toBe('disable_non_proxied_udp');

  // Turned off, the setting goes back to the browser's own value.
  await dash.getByRole('switch', { name: 'Block link-click pings' }).click();
  await expect.poll(hyperlinkAuditing).toEqual({ value: true, levelOfControl: 'controllable_by_this_extension' });
  seen.length = 0;
  await clickPingLink();
  await expect.poll(() => seen.map((s) => s.path)).toContain('/ping');

  await dash.getByRole('switch', { name: 'Keep WebRTC behind your proxy' }).click();
  await expect.poll(webrtcPolicy).toBe('default');
});

// `.php?*&ued=http$doc,to=awin1.com,urlskip=?ued` in uBlock filters – Privacy, whose hosts lead to the local server.
test('redirectors that the lists name are skipped, and let through when they carry no destination', async ({ context, sw }) => {
  const skipIds = () =>
    sw.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.id).filter((id) => id >= 30_000 && id < 31_000));
  await expect.poll(async () => (await skipIds()).length).toBeGreaterThan(200);
  const port = new URL(site).port;
  const go = `http://www.awin1.com:${port}/cread.php?awinmid=1`;
  const dest = `${site}/story?id=7&ref=a`;
  const page = await context.newPage();
  await page.goto(`${site}/start`);

  seen.length = 0;
  await page.goto(`${go}&ued=${encodeURIComponent(dest)}`).catch(() => {});
  await expect(page).toHaveURL(dest);
  expect(seen.some((s) => s.path.startsWith('/cread.php'))).toBe(false);
  await page.goBack();
  await expect(page).toHaveURL(`${site}/start`);

  // Every state of the request log from here on, not only the last. The marked address passes through it, and
  // a slow answer to the unwrap page (the log is written every 400 ms) leaves it there long enough to be written.
  await sw.evaluate(() => {
    const saved: string[] = ((globalThis as { savedLogs?: string[] }).savedLogs = []);
    chrome.storage.session.onChanged.addListener((changes) => {
      for (const [k, c] of Object.entries(changes)) if (k.startsWith('log:') && c.newValue) saved.push(JSON.stringify(c.newValue));
    });
    const dnr = chrome.declarativeNetRequest;
    const update = dnr.updateSessionRules.bind(dnr) as (o: chrome.declarativeNetRequest.UpdateRuleOptions) => Promise<void>;
    dnr.updateSessionRules = (async (o: chrome.declarativeNetRequest.UpdateRuleOptions) => {
      await new Promise((r) => setTimeout(r, 1000));
      return update(o);
    }) as typeof dnr.updateSessionRules;
  });

  // No destination in it: opened as it is, without a stop and without Velum's mark, however long it is.
  const empty = `${go}&clickref=${'x'.repeat(3000)}&ued=https%3A`;
  seen.length = 0;
  await page.goto(`${empty}#part`).catch(() => {});
  await expect(page).toHaveURL(`${empty}#part`);
  expect(await page.title()).toBe('shop');
  expect(seen.filter((s) => s.path.startsWith('/cread.php'))).toHaveLength(1);

  // The request log names the address, never the marked one.
  const id = new URL(sw.url()).host;
  const logs = () => sw.evaluate(() => (globalThis as { savedLogs?: string[] }).savedLogs!);
  await expect.poll(async () => (await logs()).at(-1) ?? '').toContain('/cread.php');
  expect((await logs()).filter((log) => log.includes('velum-skip-'))).toEqual([]);

  const dash = await context.newPage();
  await dash.goto(`chrome-extension://${id}/dashboard.html#/settings`);
  await dash.getByRole('switch', { name: 'Skip tracking redirects' }).click();
  await expect.poll(skipIds).toEqual([]);
});
