/// <reference types="chrome" />
import type { BrowserContext, Page, Worker } from '@playwright/test';
import { expect, test } from './fixtures';
import { readScriptletTable, scriptletRegistrations, serve } from './helpers';

const SITE = 'https://www.bbc.com/velum-activity';
const PAGE = `<!doctype html><html><body>
  <h1>Velum test page</h1>
  <div class="sponsored-ad">generic ad</div>
  <div class="sponsored-ad">second generic ad</div>
  <div data-component="ad-slot">site-specific ad</div>
  <aside class="newsletter">newsletter</aside>
  <iframe src="https://frame.velum-test.example/"></iframe>
</body></html>`;

async function tabIdOf(sw: Worker, pattern: string): Promise<number> {
  return sw.evaluate(async (url) => (await chrome.tabs.query({ url }))[0]!.id!, pattern);
}

async function openActivity(context: BrowserContext, sw: Worker, tabId: number): Promise<Page> {
  const dash = await context.newPage();
  await dash.goto(`chrome-extension://${new URL(sw.url()).host}/dashboard.html#/logger?tab=${tabId}`);
  await dash.getByRole('radio', { name: 'On this page' }).click();
  return dash;
}

/** A host with a scriptlet of a default list registered for it, and one of its calls. */
function scriptletHost(): { host: string; arg: string } {
  for (const { reg } of scriptletRegistrations()) {
    const table = readScriptletTable(reg.file);
    if (Object.keys(table.except).length) continue;
    for (const host of reg.hosts) {
      const call = table.calls[table.hosts[host]![0]!]!;
      if (call[1] && /^[\w.$-]+$/.test(call[1])) return { host, arg: call[1] };
    }
  }
  throw new Error('no scriptlet host in the build');
}

test('lists the hiding rules that match on the page, the user’s own first', async ({ context, sw }) => {
  await sw.evaluate(() => chrome.storage.local.set({ sites: { 'www.bbc.com': { enabled: true, hide: ['aside.newsletter'] } } }));
  const page = await context.newPage();
  await serve(page, SITE, PAGE);
  await page.goto(SITE);
  await expect.poll(() => page.locator('.sponsored-ad').first().evaluate((el) => getComputedStyle(el).display)).toBe('none');

  const dash = await openActivity(context, sw, await tabIdOf(sw, 'https://www.bbc.com/*'));
  const hiding = dash.getByRole('region', { name: 'Hidden elements' });
  const rows = hiding.locator('[data-kind]');
  await expect(rows.first()).toHaveAttribute('data-kind', 'user');
  await expect(rows.first()).toContainText('www.bbc.com##aside.newsletter');

  const generic = hiding.locator('[data-kind="generic"]', { hasText: '##.sponsored-ad' });
  await expect(generic).toHaveCount(1);
  await expect(generic).toContainText(/2$/);
  await expect(hiding.locator('[data-kind="specific"]', { hasText: 'data-component="ad-slot"' })).toHaveCount(1);
  // Nothing on the page was changed by the scan.
  expect(await page.locator('[data-component="ad-slot"]').count()).toBe(1);
});

test('lists the scriptlets that run on the page and says when a site is paused', async ({ context, sw }) => {
  const { host, arg } = scriptletHost();
  await expect
    .poll(() => sw.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).filter((s) => s.id.startsWith('velum-sl:')).length))
    .toBeGreaterThan(0);
  const url = `https://${host}/velum-activity`;
  const page = await context.newPage();
  await serve(page, url, '<!doctype html><p>scriptlets</p>');
  await page.goto(url);

  const tabId = await tabIdOf(sw, `https://${host}/*`);
  const dash = await openActivity(context, sw, tabId);
  const scriptlets = dash.getByRole('region', { name: 'Scriptlets' });
  await expect(scriptlets).toContainText(arg);
  await expect(scriptlets).toContainText('This page');

  await sw.evaluate((h) => chrome.storage.local.set({ sites: { [h]: { enabled: false } } }), host);
  await dash.getByRole('button', { name: 'Scan again' }).click();
  await expect(dash.getByText('Velum does not change this page')).toBeVisible();
  await expect(scriptlets).toContainText('No scriptlets run on this page.');
});
