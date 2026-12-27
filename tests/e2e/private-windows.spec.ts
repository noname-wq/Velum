/// <reference types="chrome" />
// A real incognito window with Velum allowed in it: pages are protected, and nothing about them reaches the disk.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Worker } from '@playwright/test';
import { expect, test } from './fixtures';

const TRACKER = 'https://www.google-analytics.com/velum-collect.js';
let server: Server;
let port = 0;
test.beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>p</title><script src="${TRACKER}"></script>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
test.afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

interface DeveloperPrivate {
  updateProfileConfiguration(change: { inDeveloperMode: boolean }): Promise<void>;
  updateExtensionConfiguration(change: { extensionId: string; incognitoAccess: boolean }): Promise<void>;
}

/** Allows Velum in incognito windows, as the switch on its page in `chrome://extensions` does; Velum restarts. */
async function allowIncognito(context: BrowserContext, sw: Worker): Promise<Worker> {
  const extensionId = new URL(sw.url()).host;
  const page = await context.newPage();
  await page.goto('chrome://extensions');
  const closed = sw.waitForEvent('close');
  await page.evaluate(async (id) => {
    const { developerPrivate } = chrome as unknown as { developerPrivate: DeveloperPrivate };
    // Without developer mode, an unpacked extension does not come back after a restart.
    await developerPrivate.updateProfileConfiguration({ inDeveloperMode: true });
    await developerPrivate.updateExtensionConfiguration({ extensionId: id, incognitoAccess: true });
  }, extensionId);
  await closed;
  // Nothing wakes the new service worker until a page loads, and none does while the extension restarts.
  await expect(() => page.goto(`chrome-extension://${extensionId}/dashboard.html`, { timeout: 2000 })).toPass({ timeout: 20_000 });
  const next = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  await page.close();
  await expect.poll(() => next.evaluate(() => chrome.extension.isAllowedIncognitoAccess()), { timeout: 20_000 }).toBe(true);
  await expect.poll(() => next.evaluate(async () => (await chrome.declarativeNetRequest.getEnabledRulesets()).length)).toBeGreaterThan(0);
  return next;
}

/** Everything on disk that says how much was blocked, and where. */
const onDisk = (sw: Worker) =>
  sw.evaluate(async () => {
    const all = await chrome.storage.local.get(null);
    const stats = all.stats as { lifetimeBlocked?: number } | undefined;
    const days = (all.insights as { days?: Record<string, { blocked: number }> } | undefined)?.days ?? {};
    return { lifetime: stats?.lifetimeBlocked ?? 0, report: Object.values(days).reduce((n, d) => n + d.blocked, 0), text: JSON.stringify(all) };
  });

test('blocks in incognito windows without counting it', async ({ context, sw: first }) => {
  const sw = await allowIncognito(context, first);
  /** Opens a page, waits until its block is logged and named, then closes it. */
  const visit = async (host: string, incognito: boolean) => {
    const tabId = await sw.evaluate(
      async ({ url, incognito }) =>
        incognito ? (await chrome.windows.create({ incognito, url }))!.tabs![0]!.id! : (await chrome.tabs.create({ url })).id!,
      { url: `http://${host}:${port}/`, incognito },
    );
    const log = () =>
      sw.evaluate(async (key) => {
        const l = (await chrome.storage.session.get(key))[key] as { private?: boolean; entries: { url: string; outcome: string; rule?: unknown }[] } | undefined;
        const block = l?.entries.find((e) => e.url.includes('velum-collect'));
        return { private: l?.private ?? false, blocked: block?.outcome === 'blocked' && !!block.rule };
      }, `log:${tabId}`);
    await expect.poll(log, { timeout: 60_000 }).toEqual({ private: incognito, blocked: true });
    await sw.evaluate((id) => chrome.tabs.remove(id), tabId);
  };

  const before = await onDisk(sw);
  await visit('secret.velum-local.test', true);
  await visit('open.velum-local.test', false);
  // The ordinary page shows when the counters have caught up; the private one came before it.
  await expect.poll(async () => (await onDisk(sw)).lifetime, { timeout: 30_000 }).toBe(before.lifetime + 1);
  await expect.poll(async () => (await onDisk(sw)).report, { timeout: 30_000 }).toBe(before.report + 1);
  expect((await onDisk(sw)).text).not.toContain('secret.velum-local');
});
