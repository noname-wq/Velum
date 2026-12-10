/// <reference types="chrome" />
import type { Worker } from '@playwright/test';
import { expect, test } from './fixtures';
import type { Insights } from '../../src/engine/insights-core';

const SITE = 'https://www.bbc.com/velum-insights-test';
// Blocked by the ad and tracker lists' host rules.
const TRACKERS = [
  'https://securepubads.g.doubleclick.net/pagead/velum-ad.js',
  'https://www.google-analytics.com/velum-collect.js',
];
const PAGE = `<!doctype html><html><body><h1>Privacy report test</h1>
  ${TRACKERS.map((src) => `<script src="${src}"></script>`).join('')}
</body></html>`;

const insightsOf = (sw: Worker) =>
  sw.evaluate(async () => (await chrome.storage.local.get('insights')).insights as Insights | undefined);

test('counts blocked trackers by company without keeping site names', async ({ context, sw }) => {
  const page = await context.newPage();
  await page.route('**/*', (route) =>
    route.request().url() === SITE
      ? route.fulfill({ contentType: 'text/html', body: PAGE })
      : route.fulfill({ status: 200, body: '' }),
  );
  await page.goto(SITE);

  await expect
    .poll(async () => Object.values((await insightsOf(sw))?.days ?? {}).reduce((n, d) => n + d.blocked, 0), { timeout: 20_000 })
    .toBe(2);
  const stored = (await insightsOf(sw))!;
  expect(JSON.stringify(stored)).not.toContain('bbc');
  const day = Object.values(stored.days)[0]!;
  expect(Object.keys(day.domains).sort()).toEqual(['doubleclick.net', 'google-analytics.com']);

  const ui = await context.newPage();
  await ui.goto(`chrome-extension://${new URL(sw.url()).host}/dashboard.html#/insights`);
  const row = ui.locator('li', { hasText: 'Google' });
  await expect(row).toContainText('1 site');
  await expect(row).toContainText('2 blocked');

  // “Clear report” deletes it.
  await ui.getByRole('button', { name: 'Clear report' }).click();
  await ui.getByRole('button', { name: 'Delete' }).click();
  await expect.poll(() => insightsOf(sw)).toBeUndefined();
  await expect(ui.getByText('Nothing to report yet')).toBeVisible();

  // Off: nothing is recorded.
  await sw.evaluate(async () => {
    const { settings = {} } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...(settings as object), privacyReport: false } });
  });
  await expect(ui.getByText('The privacy report is off')).toBeVisible();
  await page.reload();
  await page.waitForTimeout(7000);
  expect(await insightsOf(sw)).toBeUndefined();
});
