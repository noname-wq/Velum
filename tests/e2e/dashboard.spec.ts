/// <reference types="chrome" />
import { expect, test } from './fixtures';

test('filter lists page reflects the live engine state', async ({ context, sw }) => {
  const id = new URL(sw.url()).host;
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/dashboard.html#/lists`);

  await expect(page.getByRole('heading', { name: 'Filter lists' })).toBeVisible();
  // Default lists are live in the browser…
  const easylist = page.locator('div.flex.items-center.gap-4', { hasText: 'EasyList' }).first();
  await expect(easylist.getByText('Active')).toBeVisible();
  // …and turning one off disables its ruleset.
  await page.getByRole('switch', { name: 'Enable Chat & social widgets' }).click();
  await expect
    .poll(() => sw.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets()))
    .toContain('annoyances-adguard-widgets');
  await page.getByRole('switch', { name: 'Enable EasyList' }).click();
  await expect
    .poll(() => sw.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets()))
    .not.toContain('ads-easylist');
});
