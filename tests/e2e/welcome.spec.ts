/// <reference types="chrome" />
import { expect, test } from './fixtures';

test('first-run setup opens on install and applies the choices in one go', async ({ context, sw }) => {
  const id = new URL(sw.url()).host;
  // Installing Velum opens the setup page.
  await expect.poll(() => context.pages().some((p) => p.url().endsWith('/dashboard.html#/welcome'))).toBe(true);

  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/dashboard.html#/welcome`);
  await expect(page.getByRole('heading', { name: 'How strict should Velum be?' })).toBeVisible();

  // 1. Protection level.
  await page.getByRole('radio', { name: /^Strict/ }).click();
  await page.getByRole('button', { name: 'Continue' }).click();

  // 2. Regional lists (the test browser prefers English, so none is suggested).
  await expect(page.getByRole('heading', { name: 'Which languages do you read?' })).toBeVisible();
  await page.getByRole('button', { name: /Show other languages/ }).click();
  await page.getByRole('switch', { name: 'Enable Ukrainian' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();

  // 3. Cookie banners.
  await page.getByRole('switch', { name: 'Reject cookies automatically' }).click();
  await page.getByRole('button', { name: 'Finish setup' }).click();
  await expect(page).toHaveURL(/#\/overview$/);

  const stored = await sw.evaluate(() => chrome.storage.local.get(['settings', 'lists']));
  expect(stored.settings).toMatchObject({ defaultProfile: 'strict', autoReject: false });
  expect(stored.lists).toEqual({ 'adguard-ukrainian': true });
  await expect
    .poll(() => sw.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets()))
    .toContain('ads-adguard-ukrainian');

  // Running setup again starts from the current choices.
  await page.goto(`chrome-extension://${id}/dashboard.html#/settings`);
  await page.getByRole('link', { name: 'Run setup again' }).click();
  await expect(page.getByRole('radio', { name: /^Strict/ })).toHaveAttribute('aria-checked', 'true');
});
