/// <reference types="chrome" />
// Managed configuration: a real Chromium policy, read by the browser from its
// policy directory and handed to Velum through `chrome.storage.managed`.
//
// Chromium reads policies only from a fixed system directory
// (`/etc/opt/chrome_for_testing/policies/managed` for Playwright's build), which
// a test cannot write to. So Chromium is started through a small wrapper that
// runs it in its own user and mount namespace, with a temporary overlay on
// `/etc` holding the test's policy file. Where unprivileged namespaces are not
// allowed, the test is skipped, except in CI, where it fails.
import { chromium, type BrowserContext } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test as base } from './fixtures';

/** Where Chromium builds look for managed policies (Chromium, Google Chrome, Chrome for Testing). */
const POLICY_DIRS = ['chromium/policies/managed', 'opt/chrome/policies/managed', 'opt/chrome_for_testing/policies/managed'];
const LIST = '||blocked.velum-local.test^\n';

function namespacesWork(): boolean {
  try {
    execFileSync('unshare', ['--user', '--map-root-user', '--mount', 'true'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** The id Chromium gives an unpacked extension: SHA-256 of its path, in the letters a–p. */
function unpackedId(dir: string): string {
  const hex = createHash('sha256').update(realpathSync(dir)).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

const test = base.extend<{ listUrl: string; policy: Record<string, unknown> }>({
  listUrl: async ({}, use) => {
    const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/plain' }).end(LIST));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    await use(`http://lists.velum-local.test:${(server.address() as AddressInfo).port}/corp.txt`);
    server.close();
  },
  policy: async ({ listUrl }, use) => {
    await use({
      settings: { defaultProfile: 'strict', gpc: false },
      // `no-such-list` passes the schema but not Velum's validator.
      lists: { 'adguard-cookies': false, 'no-such-list': true },
      sites: { 'intranet.velum-local.test': { enabled: false } },
      allowPause: false,
      allowSync: false,
      subscriptions: [listUrl],
    });
  },
  context: async ({ extensionPath, policy }, use, testInfo) => {
    if (!namespacesWork()) {
      const why = 'unprivileged user namespaces are not available';
      if (process.env.CI) throw new Error(why);
      testInfo.skip(true, why);
    }
    const dir = mkdtempSync(path.join(tmpdir(), 'velum-policy-'));
    const upper = path.join(dir, 'upper');
    const work = path.join(dir, 'work');
    mkdirSync(work);
    const file = JSON.stringify({ '3rdparty': { extensions: { [unpackedId(extensionPath)]: policy } } });
    for (const p of POLICY_DIRS) {
      mkdirSync(path.join(upper, p), { recursive: true });
      writeFileSync(path.join(upper, p, 'velum.json'), file);
    }
    const wrapper = path.join(dir, 'chromium');
    writeFileSync(
      wrapper,
      `#!/bin/sh
exec unshare --user --map-root-user --mount -- /bin/sh -c 'mount -t overlay overlay -o "lowerdir=/etc,upperdir=$1,workdir=$2" /etc || exit 1; shift 2; exec "$@"' sh ${JSON.stringify(upper)} ${JSON.stringify(work)} ${JSON.stringify(chromium.executablePath())} "$@"
`,
    );
    chmodSync(wrapper, 0o755);
    const context: BrowserContext = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      executablePath: wrapper,
      headless: true,
      args: [
        `--disable-extensions-except=${extensionPath}`,
        `--load-extension=${extensionPath}`,
        '--host-resolver-rules=MAP *.velum-local.test 127.0.0.1',
      ],
    });
    await use(context);
    await context.close();
    // The overlay leaves its work directory without permissions.
    execFileSync('chmod', ['-R', 'u+rwx', dir]);
    rmSync(dir, { recursive: true, force: true });
  },
});

test('an organisation’s policy is enforced, locked in the interface and kept out of the user’s data', async ({ context, sw, listUrl }) => {
  const id = new URL(sw.url()).host;
  // The browser hands the policy over as written.
  expect(await sw.evaluate(() => chrome.storage.managed.get(null))).toMatchObject({ allowSync: false, settings: { gpc: false } });

  // The user's own choices: a pause on one site (ignored: pausing is not allowed).
  await sw.evaluate(() => chrome.storage.local.set({ sites: { 'user.velum-local.test': { enabled: false } } }));
  const dynamic = () => sw.evaluate(() => chrome.declarativeNetRequest.getDynamicRules());

  // Applied: strict by default, no GPC header, only the managed pause, the managed list compiled.
  await expect.poll(async () => (await dynamic()).find((r) => r.id === 1)?.condition.requestDomains).toEqual(['intranet.velum-local.test']);
  await expect.poll(async () => (await dynamic()).some((r) => r.id === 2)).toBe(true);
  expect((await dynamic()).some((r) => r.id === 4)).toBe(false);
  await expect
    .poll(async () => JSON.stringify(await dynamic()), { timeout: 20_000 })
    .toContain('blocked.velum-local.test');
  expect(await sw.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets())).not.toContain('annoyances-adguard-cookies');

  // Settings: the policy is named, its ignored entry listed, its controls locked.
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/dashboard.html#/settings`);
  await expect(page.getByRole('heading', { name: 'Managed by your organisation' })).toBeVisible();
  await expect(page.getByText('lists.no-such-list')).toBeVisible();
  const gpc = page.getByRole('switch', { name: 'Send Global Privacy Control' });
  await expect(gpc).toBeDisabled();
  await expect(gpc).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByRole('radio', { name: 'Strict' }).first()).toBeDisabled();
  await expect(page.getByRole('radio', { name: 'Strict' }).first()).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('switch', { name: 'Hide cookie banners' })).toBeDisabled();
  await expect(page.getByRole('switch', { name: 'Sync across browsers' })).toBeDisabled();
  await expect(page.getByText('Sync is turned off by your organisation.')).toBeVisible();

  // The notes fit a phone-sized window.
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.setViewportSize({ width: 1280, height: 800 });

  // A free switch still works, and writes the user's own settings only.
  await page.getByRole('switch', { name: 'Clean links' }).click();
  await expect
    .poll(() => sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings))
    .toMatchObject({ cleanLinks: false, gpc: true, defaultProfile: 'balanced' });

  // The command palette shows locked switches and does not change them.
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox').fill('global privacy');
  const option = palette.getByRole('option').first();
  await expect(option).toContainText('Set by your organisation');
  await expect(option).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Enter');
  await expect(palette.getByRole('status')).toContainText('Set by your organisation');
  await page.keyboard.press('Escape');

  // My filters: the managed subscription cannot be switched off or removed.
  await page.goto(`chrome-extension://${id}/dashboard.html#/rules`);
  const row = page.locator('div.flex', { hasText: listUrl }).filter({ has: page.getByRole('switch') }).last();
  await expect(row).toContainText('Set by your organisation');
  await expect(row.getByRole('switch')).toBeDisabled();
  await expect(row.getByRole('button', { name: /^Remove/ })).toHaveCount(0);

  // The popup: protection cannot be paused.
  const popup = await context.newPage();
  await popup.addInitScript(() => {
    chrome.tabs.query = (async () => [{ id: 1, url: 'https://user.velum-local.test/' }]) as unknown as typeof chrome.tabs.query;
  });
  await popup.goto(`chrome-extension://${id}/popup.html`);
  await expect(popup.getByRole('switch', { name: 'Protection on this site' })).toBeDisabled();
  await expect(popup.getByRole('switch', { name: 'Protection on this site' })).toHaveAttribute('aria-checked', 'true');
  await expect(popup.locator('[data-managed]')).toBeVisible();
  await expect(popup.getByRole('button', { name: /Cookie banners/ })).toBeDisabled();
});
