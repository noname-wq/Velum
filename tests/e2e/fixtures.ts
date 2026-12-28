/// <reference types="chrome" />
// Callbacks passed to `sw.evaluate` run inside the extension service worker.
import { test as base, chromium, type BrowserContext, type Worker } from '@playwright/test';
import path from 'node:path';

/** `VELUM_OUT_DIR`: where the build went, as in `wxt.config.ts`. */
const EXTENSION = path.resolve(process.env.VELUM_OUT_DIR ?? '.output', 'chrome-mv3');

/**
 * Chromium with the production build of Velum loaded (run `npm run build` first).
 * A spec may load another build with `test.use({ extensionPath })`, and name real hosts
 * that must never be reached with `test.use({ offlineHosts })`.
 */
export const test = base.extend<{ extensionPath: string; offlineHosts: string[]; context: BrowserContext; sw: Worker }>({
  extensionPath: [EXTENSION, { option: true }],
  offlineHosts: [[], { option: true }],
  context: async ({ extensionPath, offlineHosts }, use) => {
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: true,
      args: [
        `--disable-extensions-except=${extensionPath}`,
        `--load-extension=${extensionPath}`,
        // Hosts served by a test's own local HTTP server (see `privacy.spec.ts`).
        `--host-resolver-rules=${['MAP *.velum-local.test 127.0.0.1', 'MAP *.awin1.com 127.0.0.1', ...offlineHosts.map((h) => `MAP ${h} ~NOTFOUND`)].join(', ')}`,
      ],
    });
    await use(context);
    await context.close();
  },
  sw: async ({ context }, use) => {
    const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    // Wait until the background has enabled the rulesets after install.
    await expect.poll(
      () => sw.evaluate(async () => ((await chrome.storage.local.get('engine')).engine as { enabled: string[] } | undefined)?.enabled.length ?? 0),
      { timeout: 20_000 },
    ).toBeGreaterThan(0);
    await use(sw);
  },
});

export const expect = test.expect;
