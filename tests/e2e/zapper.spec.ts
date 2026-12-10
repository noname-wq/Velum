/// <reference types="chrome" />
import type { Page, Worker } from '@playwright/test';
import { expect, test } from './fixtures';
import { readJson, serve } from './helpers';

const SITE = 'https://zapper.velum.test/article';
const PAGE = `<!doctype html><html><body style="margin:0">
  <main id="content">
    <h1>Article</h1>
    <div class="promo card" style="height:80px;margin:8px">first promo</div>
    <div class="promo card" style="height:80px;margin:8px">second promo</div>
    <p id="text">Article text</p>
  </main>
</body></html>`;

const sites = (sw: Worker) =>
  sw.evaluate(async () => ((await chrome.storage.local.get('sites')).sites ?? {}) as Record<string, { hide?: string[] }>);

/** Starts the zapper the way the popup does (`startZapper`): its English text first, then the script. */
async function startZapper(sw: Worker, locale = 'en') {
  const file = readJson<Record<string, { message: string }>>(`_locales/${locale}/messages.json`);
  const messages = Object.fromEntries(Object.entries(file).filter(([k]) => k.startsWith('zapper_')).map(([k, v]) => [k, v.message]));
  await sw.evaluate(async (text) => {
    const [tab] = await chrome.tabs.query({ url: 'https://zapper.velum.test/*' });
    const target = { tabId: tab!.id!, frameIds: [0] };
    await chrome.scripting.executeScript({
      target,
      func: (t: unknown) => void ((globalThis as { __velumZapperText?: unknown }).__velumZapperText = t),
      args: [text],
    });
    await chrome.scripting.executeScript({ target, files: ['/zapper.js'] });
  }, { locale, messages });
}

const display = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => getComputedStyle(el).display);

test('picks an element, hides it for the site, undoes and re-applies on reload', async ({ context, sw }) => {
  const page = await context.newPage();
  await serve(page, SITE, PAGE);
  await page.goto(SITE);
  await startZapper(sw);
  const panel = page.getByRole('dialog', { name: 'Velum: hide element' });
  await expect(panel).toBeVisible();

  // Clicks land on the zapper's pane, not on the page.
  await page.evaluate(() => {
    (window as { clicks?: number }).clicks = 0;
    document.querySelector('main')!.addEventListener('click', () => ((window as { clicks?: number }).clicks! += 1));
  });
  const promo = page.locator('.promo').first();
  const box = (await promo.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.click(box.x + 20, box.y + 20);
  expect(await page.evaluate(() => (window as { clicks?: number }).clicks)).toBe(0);

  // The default selector matches only the picked element; the broadest one matches both promos.
  await expect(panel.getByText('Matches only this element')).toBeVisible();
  const slider = panel.getByRole('slider', { name: 'Selector precision' });
  await slider.fill('0');
  await expect(panel.getByText('Matches 2 elements')).toBeVisible();
  const selector = (await panel.locator('code').textContent())!;
  // Equal reach: the shorter selector wins.
  expect(selector).toBe('div.card');

  await panel.getByRole('button', { name: 'Hide', exact: true }).click();
  await expect(panel.getByText('1 hidden on this page')).toBeVisible();
  await expect.poll(() => display(page, '.promo')).toBe('none');
  expect(await display(page, '#text')).toBe('block');
  expect((await sites(sw))['zapper.velum.test']?.hide).toEqual([selector]);

  // Undo lifts the rule from the page and from storage.
  await page.keyboard.press('Control+z');
  await expect(panel.getByText('Nothing hidden yet')).toBeVisible();
  await expect.poll(() => display(page, '.promo')).toBe('block');
  expect((await sites(sw))['zapper.velum.test']).toBeUndefined();

  // Hide again, close, and reload: the stored rule applies on its own.
  await page.mouse.click(box.x + 20, box.y + 20);
  await slider.fill('0');
  await panel.getByRole('button', { name: 'Hide', exact: true }).click();
  await expect.poll(() => display(page, '.promo')).toBe('none');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);

  await page.reload();
  await expect.poll(() => display(page, '.promo')).toBe('none');

  // Not while Velum is paused on the site.
  await sw.evaluate(async () => {
    const { sites } = await chrome.storage.local.get('sites');
    (sites as Record<string, { enabled: boolean }>)['zapper.velum.test']!.enabled = false;
    await chrome.storage.local.set({ sites });
  });
  await page.reload();
  expect(await display(page, '.promo')).toBe('block');
});

test('refuses selectors that could break out of their rule', async ({ context, sw }) => {
  const page = await context.newPage();
  await serve(page, SITE, PAGE);
  await page.goto(SITE);
  await startZapper(sw);
  await expect(page.getByRole('dialog', { name: 'Velum: hide element' })).toBeVisible();
  // The zapper's isolated world can message the background; an unsafe selector is refused.
  const res = await sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://zapper.velum.test/*' });
    const [r] = await chrome.scripting.executeScript({
      target: { tabId: tab!.id! },
      func: () => chrome.runtime.sendMessage({ type: 'zap:add', selector: 'a{} body{display:none' }).catch(() => undefined),
    });
    return r!.result;
  });
  expect((res as { ok?: boolean } | null)?.ok).toBeFalsy();
  expect((await sites(sw))['zapper.velum.test']).toBeUndefined();
});

test('reports what was hidden through a page the user reviews first', async ({ context, sw }) => {
  const page = await context.newPage();
  await serve(page, `${SITE}?session=secret`, PAGE);
  await page.goto(`${SITE}?session=secret`);
  await startZapper(sw);
  const panel = page.getByRole('dialog', { name: 'Velum: hide element' });
  await expect(panel.getByRole('button', { name: 'Report' })).toBeHidden();

  const box = (await page.locator('.promo').first().boundingBox())!;
  await page.mouse.click(box.x + 20, box.y + 20);
  await panel.getByRole('button', { name: 'Hide', exact: true }).click();
  await expect(panel.getByText('1 hidden on this page')).toBeVisible();

  // The report page opens next to the tab; nothing is opened on a tracker yet.
  const [report] = await Promise.all([context.waitForEvent('page'), panel.getByRole('button', { name: 'Report' }).click()]);
  await report.waitForLoadState();
  expect(report.url()).toMatch(/^chrome-extension:\/\/[^/]+\/dashboard\.html#\/report\?kind=missed/);
  await expect(report.getByRole('heading', { name: 'Report a missed ad' })).toBeVisible();
  // The query string is left out of the address; the hidden selector becomes a site filter.
  await expect(report.getByRole('textbox', { name: 'Page address' })).toHaveValue('https://zapper.velum.test/article');
  const preview = report.locator('pre').last();
  await expect(preview).toContainText('`https://zapper.velum.test/article`');
  await expect(preview).toContainText('zapper.velum.test##');
  await expect(preview).not.toContainText('secret');
  await expect(report.getByRole('combobox', { name: 'Filter list' })).toHaveValue('ads-easylist');
  expect(context.pages().some((p) => /github\.com|gitlab\.com/.test(p.url()))).toBe(false);

  // Only top frames of web pages may open it, and only with safe selectors.
  const res = await sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://zapper.velum.test/*' });
    const [r] = await chrome.scripting.executeScript({
      target: { tabId: tab!.id! },
      func: () => chrome.runtime.sendMessage({ type: 'report:open', selectors: ['a{}'] }).catch(() => undefined),
    });
    return r!.result;
  });
  expect(res).toBeFalsy();
});
