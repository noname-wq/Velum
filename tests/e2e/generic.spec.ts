/// <reference types="chrome" />
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { readJson, serve } from './helpers';
import type { LazyGeneric } from '../../src/engine/generic';

const RULESET = 'ads-easylist';
const data = readJson<LazyGeneric>(`cosmetic/${RULESET}.generic.json`);

/** A plain class selector of the list that a site lifts with `site#@#.name`. */
function liftedClass(): { host: string; name: string } | null {
  for (const [host, sels] of Object.entries(data.except)) {
    if (host.includes('*') || !host.includes('.')) continue;
    const sel = sels.find((s) => /^\.[a-z][\w-]*$/i.test(s) && data.keyed[s]?.includes(s));
    if (sel) return { host, name: sel.slice(1) };
  }
  return null;
}

const display = (page: Page, id: string) => page.locator(`#${id}`).evaluate((el) => getComputedStyle(el).display);

test('hides generic matches as the page builds and honours a per-site exception', async ({ context, sw: _ }) => {
  const lifted = liftedClass();
  test.skip(!lifted, 'the list has no plain class selector lifted on a site');
  const { host, name } = lifted!;
  const body = `<!doctype html><html><body>
    <div id="content">Article</div>
    <div class="${name}" id="target">ad</div>
    <script>setTimeout(() => {
      const late = document.createElement('div');
      late.id = 'late';
      document.body.append(late);
      setTimeout(() => late.className = ${JSON.stringify(name)}, 50);
    }, 300);</script>
  </body></html>`;
  const page = await context.newPage();
  const elsewhere = 'https://www.example.org/velum-generic';
  const excepted = `https://${host}/velum-generic`;
  await serve(page, elsewhere, body);
  await page.goto(elsewhere);
  await expect.poll(() => display(page, 'target')).toBe('none');
  // An element that gains the class later is hidden too.
  await expect.poll(() => page.locator('#late').count()).toBe(1);
  await expect.poll(() => display(page, 'late')).toBe('none');
  expect(await display(page, 'content')).toBe('block');

  await page.unrouteAll();
  await serve(page, excepted, body);
  await page.goto(excepted);
  await expect.poll(() => page.locator('#late').count()).toBe(1);
  await page.waitForTimeout(500);
  expect(await display(page, 'target')).toBe('block');
  expect(await display(page, 'late')).toBe('block');
});

test('only a small static stylesheet is registered; the rest waits for classes and ids', async ({ sw }) => {
  const registered = () =>
    sw.evaluate(async () => {
      const [s] = await chrome.scripting.getRegisteredContentScripts({ ids: ['velum-generic-cosmetics'] });
      return { js: s?.js ?? [], css: s?.css ?? [] };
    });
  // Content scripts register in their own queue, after the rulesets.
  await expect.poll(async () => (await registered()).js).toEqual(['generic.js']);
  const script = await registered();
  // Cookie-notice lists are applied lazily only (they wait for auto-reject).
  expect(script.css.some((f) => f.includes('annoyances-adguard-cookies'))).toBe(false);
  expect(script.css).toContain(`cosmetic/${RULESET}.css`);
});

test('cookie-notice generic hiding waits until auto-reject has settled', async ({ context, sw: _ }) => {
  const consent = readJson<LazyGeneric>('cosmetic/annoyances-adguard-cookies.generic.json');
  const id = Object.keys(consent.keyed).find((k) => /^#[a-z][\w-]*$/i.test(k) && consent.keyed[k]!.includes(k))?.slice(1);
  test.skip(!id, 'the cookie-notice list has no plain id selector');
  const page = await context.newPage();
  const url = 'https://www.example.org/velum-consent-generic';
  await serve(page, url, `<!doctype html><html><body><div id="${id}">Cookie notice</div></body></html>`);
  await page.goto(url);
  await page.waitForTimeout(500);
  // Auto-reject runs first and finds no consent platform, then the list applies.
  expect(await display(page, id!)).not.toBe('none');
  await expect.poll(() => display(page, id!), { timeout: 8_000 }).toBe('none');
});
