/// <reference types="chrome" />
import { expect, test } from './fixtures';

test('command palette finds and runs settings, lists and sites', async ({ context, sw }) => {
  const id = new URL(sw.url()).host;
  await sw.evaluate(() => chrome.storage.local.set({ sites: { 'shop.example.org': { enabled: false } } }));
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/dashboard.html#/settings`);
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  const search = palette.getByRole('combobox');
  // The dashboard renders once its texts have loaded; shortcuts work from then on.
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();

  // Ctrl+K opens it with suggestions; Escape closes it.
  await page.keyboard.press('Control+k');
  await expect(search).toBeFocused();
  await expect(palette.getByRole('option', { name: /Request log/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();

  // A switch flips in place and the Settings page follows.
  await page.getByRole('button', { name: 'Search' }).click();
  await search.fill('utm');
  await expect(palette.getByRole('option').first()).toContainText('Clean links');
  await page.keyboard.press('Enter');
  await expect(palette.getByRole('option').first()).toContainText('Off');
  await expect.poll(() => sw.evaluate(async () => ((await chrome.storage.local.get('settings')).settings as { cleanLinks?: boolean } | undefined)?.cleanLinks)).toBe(false);
  await expect(page.getByRole('switch', { name: 'Clean links' })).toHaveAttribute('aria-checked', 'false');

  // Lists switch the same way as on the Filter lists page.
  await search.fill('easylist');
  await page.keyboard.press('Enter');
  await expect
    .poll(() => sw.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets()))
    .not.toContain('ads-easylist');

  // Sites open at their entry.
  await search.fill('shop');
  await page.keyboard.press('Enter');
  await expect(palette).toBeHidden();
  await expect(page).toHaveURL(/#\/sites\?host=shop\.example\.org$/);
  await expect(page.locator('[aria-current="true"]')).toContainText('shop.example.org');

  // No match says so; Ctrl+K closes it again.
  await page.keyboard.press('Control+k');
  await search.fill('nothing-matches-this');
  await expect(palette.getByText(/Nothing matches/)).toBeVisible();
  await page.keyboard.press('Control+k');
  await expect(palette).toBeHidden();
});
