/// <reference types="chrome" />
import type { Page, Worker } from '@playwright/test';
import { expect, test } from './fixtures';
import { readJson } from './helpers';

// A real host from the compiled phishing list. Every request in these tests is
// answered by Playwright, so nothing ever reaches it.
const HOST = readJson<string[]>('threats/security-phishing.json').find((h) => !/^[\d.]+$/.test(h))!;
const TARGET = `http://${HOST}/login?next=%2Faccount`;
const START = 'https://start.velum-local.test/';

const threatRuleIds = (sw: Worker) =>
  sw.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).map((r) => r.id).filter((id) => id >= 50 && id < 60));

/** Answers every web request with a small page and records which ones arrived. */
async function serve(page: Page) {
  const served: string[] = [];
  // Web addresses only: the warning page's own scripts must load from the extension.
  await page.route(/^https?:/, (route) => {
    served.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>served</title><h1>Served</h1>' });
  });
  return served;
}

test('a dangerous site shows a warning instead of loading, and can be opened in one tab', async ({ context, sw }) => {
  await expect.poll(() => threatRuleIds(sw)).toContain(50);
  const page = await context.newPage();
  const served = await serve(page);
  await page.goto(START);
  await page.goto(TARGET);

  await expect(page.getByRole('heading', { name: 'This site may be dangerous' })).toBeVisible();
  expect(page.url()).toMatch(/^chrome-extension:\/\/[^/]+\/warning\.html#/);
  expect(decodeURI(new URL(page.url()).hash.slice(1))).toBe(TARGET);
  await expect(page.locator('#host')).toHaveText(HOST);
  await expect(page.locator('#lists')).toHaveText('Reported by Phishing URL Blocklist.');
  // A mistake can be reported to the list's maintainers, after the user reviews it.
  await page.locator('summary', { hasText: 'Details' }).click();
  const [report] = await Promise.all([context.waitForEvent('page'), page.getByRole('button', { name: 'Not dangerous? Report a mistake' }).click()]);
  await expect(report.getByRole('heading', { name: 'Report a site listed by mistake' })).toBeVisible();
  await expect(report.getByRole('textbox', { name: 'Page address' })).toHaveValue(`http://${HOST}/login`);
  await expect(report.getByRole('button', { name: 'Open on GitLab' })).toBeEnabled();
  await report.close();
  expect(served.filter((u) => u.includes(HOST))).toEqual([]);

  // Go back returns to the page before; the warning does not stay in history.
  await page.getByRole('button', { name: 'Go back' }).click();
  await expect(page).toHaveURL(START);

  // Continue anyway: the site loads in this tab, with its own resources.
  await page.goto(TARGET);
  await page.locator('summary', { hasText: 'Details' }).click();
  await page.getByRole('button', { name: 'Continue anyway' }).click();
  await expect(page).toHaveURL(TARGET);
  await expect(page.getByRole('heading', { name: 'Served' })).toBeVisible();
  expect(served).toContain(TARGET);
  await page.goBack();
  await expect(page).toHaveURL(START);

  // Another tab still gets the warning; a tab opened straight onto it offers to close.
  const [other] = await Promise.all([
    context.waitForEvent('page'),
    page.evaluate((url) => window.open(url), `https://www.${HOST}/`),
  ]);
  await expect(other).toHaveURL(/\/warning\.html#https:\/\/www\./);
  const close = other.getByRole('button', { name: 'Close tab' });
  await expect(close).toBeVisible();
  await Promise.all([other.waitForEvent('close'), close.click()]);

  // The allowance ends with the tab.
  const bypass = () =>
    sw.evaluate(async () => (await chrome.declarativeNetRequest.getSessionRules()).filter((r) => r.id >= 2_100_000_000).length);
  expect(await bypass()).toBe(1);
  await page.close();
  await expect.poll(bypass).toBe(0);
});

test('turning the security lists off removes the warnings; paused sites are left alone', async ({ context, sw }) => {
  await expect.poll(() => threatRuleIds(sw)).toContain(50);
  await sw.evaluate((host) => chrome.storage.local.set({ sites: { [host]: { enabled: false } } }), HOST);
  const page = await context.newPage();
  const served = await serve(page);
  await expect
    .poll(async () => {
      await page.goto(TARGET);
      return page.url();
    })
    .toBe(TARGET);
  expect(served).toContain(TARGET);

  await sw.evaluate(() => chrome.storage.local.set({ sites: {}, lists: { urlhaus: false, phishing: false, 'ubo-badware': false } }));
  await expect.poll(() => threatRuleIds(sw)).toEqual([]);
  await page.goto(TARGET);
  expect(page.url()).toBe(TARGET);
});

test('sites whose pages a security list blocks get the warning too, not the browser’s error page', async ({ context, sw }) => {
  await expect.poll(() => threatRuleIds(sw)).toContain(50);
  // A host of the rule that blocks pages only, whatever their address.
  const rules = readJson<{ action: { type: string }; condition: { requestDomains?: string[]; resourceTypes?: string[] } }[]>('rulesets/security-ubo-badware.json');
  const pagesOnly = rules.find(({ action, condition: { requestDomains, resourceTypes, ...rest } }) =>
    action.type === 'block' && requestDomains && resourceTypes?.join() === 'main_frame' && !Object.keys(rest).length)!;
  const host = pagesOnly.condition.requestDomains![0]!;
  const page = await context.newPage();
  const served = await serve(page);
  await page.goto(`https://${host}/offer`);
  await expect(page.getByRole('heading', { name: 'This site may be dangerous' })).toBeVisible();
  await expect(page.locator('#lists')).toHaveText('Reported by uBlock filters – Badware risks.');

  await page.locator('summary', { hasText: 'Details' }).click();
  await page.getByRole('button', { name: 'Continue anyway' }).click();
  await expect(page).toHaveURL(`https://${host}/offer`);
  expect(served).toContain(`https://${host}/offer`);
});

test('malware on bare IP addresses is blocked by the merged rules', async ({ sw }) => {
  const [address] = readJson<string[]>('threats/security-urlhaus.json').filter((h) => /^\d+(?:\.\d+){3}$/.test(h));
  const matched = (url: string) =>
    sw.evaluate(
      async (u) =>
        (await chrome.declarativeNetRequest.testMatchOutcome({ url: u, type: 'script', initiator: 'https://news.example', tabId: -1 })).matchedRules.map((r) => r.rulesetId),
      url,
    );
  expect(await matched(`http://${address}:8080/bin.sh`)).toContain('security-urlhaus');
  expect(await matched('http://203.0.113.7/bin.sh')).not.toContain('security-urlhaus');
});
