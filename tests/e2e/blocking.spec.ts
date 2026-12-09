/// <reference types="chrome" />
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

const SITE = 'https://www.bbc.com/velum-test';

const PAGE = `<!doctype html><html><body>
  <h1>Velum test page</h1>
  <div class="content" id="content">Article</div>
  <div class="sponsored-ad" id="generic-ad">generic ad</div>
  <div data-component="ad-slot" id="site-ad">site-specific ad</div>
  <script src="/app.js"></script>
  <script src="https://www.googletagmanager.com/gtag/js?id=G-TEST"></script>
  <img src="https://securepubads.g.doubleclick.net/pagead/ad.gif">
</body></html>`;

/** Serves the test page and answers every other request with an empty 200. */
async function openTestPage(page: Page) {
  const blocked: string[] = [];
  page.on('requestfailed', (r) => {
    if (r.failure()?.errorText.includes('ERR_BLOCKED_BY_CLIENT')) blocked.push(new URL(r.url()).hostname);
  });
  await page.route('**/*', (route) =>
    route.request().url() === SITE
      ? route.fulfill({ contentType: 'text/html', body: PAGE })
      : route.fulfill({ status: 200, body: '' }),
  );
  await page.goto(SITE);
  await page.waitForLoadState('load');
  return blocked;
}

const display = (page: Page, id: string) =>
  page.locator(`#${id}`).evaluate((el) => getComputedStyle(el).display);

test('blocks ads and trackers and hides ad elements', async ({ context, sw }) => {
  const page = await context.newPage();
  const blocked = await openTestPage(page);

  // doubleclick is blocked; gtag.js is answered with a surrogate by a
  // `$redirect` rule (see redirects.spec.ts), so it is not in `blocked`.
  await expect.poll(() => blocked).toContain('securepubads.g.doubleclick.net');
  await expect.poll(() => display(page, 'generic-ad')).toBe('none');
  await expect.poll(() => display(page, 'site-ad')).toBe('none');
  expect(await display(page, 'content')).toBe('block');

  const matched = await sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://www.bbc.com/*' });
    const { rulesMatchedInfo } = await chrome.declarativeNetRequest.getMatchedRules({ tabId: tab!.id! });
    return rulesMatchedInfo.map((m) => m.rule.rulesetId.split('-', 1)[0]).sort();
  });
  // doubleclick and googletagmanager are both in ad and tracker lists; whichever
  // rule wins, matches must map back to those counter categories.
  expect(matched.length).toBeGreaterThanOrEqual(2);
  expect(matched.every((c) => c === 'ads' || c === 'trackers')).toBe(true);
});

test('pausing a site lets everything through', async ({ context, sw }) => {
  await sw.evaluate(() => chrome.storage.local.set({ sites: { 'www.bbc.com': { enabled: false } } }));
  await expect
    .poll(() => sw.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).some((r) => r.id === 1)))
    .toBe(true);
  // Content-script exclusions are applied in a separate, slower queue.
  await expect
    .poll(() =>
      sw.evaluate(async () => {
        const [generic] = await chrome.scripting.getRegisteredContentScripts({ ids: ['velum-generic-cosmetics'] });
        return generic?.excludeMatches?.includes('*://www.bbc.com/*') ?? false;
      }),
    )
    .toBe(true);

  const page = await context.newPage();
  const blocked = await openTestPage(page);
  await page.waitForTimeout(500);
  expect(blocked).toEqual([]);
  expect(await display(page, 'generic-ad')).toBe('block');
  expect(await display(page, 'site-ad')).toBe('block');
});
