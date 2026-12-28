/// <reference types="chrome" />
// Filters for the frames inside a site (`example.com>>##+js(…)`): from the bundled lists and from My filters.
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { BrowserContext, Frame, Page, Worker } from '@playwright/test';
import type { ScriptletTable } from '../../src/engine/page-activity-core';
import { expect, test } from './fixtures';
import { DEFAULT_RULESETS, OUTPUT, readJson } from './helpers';

const PLAYER = 'https://player.velum-frame.example/embed';
const NESTED = 'https://nested.velum-frame.example/embed';

/** A site whose frames may not open windows, and a host the filter leaves alone, from the lists in the build. */
function findNoWindowOpen(): { site: string; excluded: string } {
  for (const id of DEFAULT_RULESETS.filter((r) => existsSync(path.join(OUTPUT, `scriptlets/${r}.frames.json`)))) {
    const table = readJson<ScriptletTable>(`scriptlets/${id}.frames.json`);
    const call = table.calls.findIndex((c) => c.length === 1 && c[0] === 'ubo-nowoif');
    const plain = (map: Record<string, number[]>, end: RegExp) => Object.keys(map).find((h) => map[h]!.includes(call) && end.test(h));
    const site = plain(table.hosts, /^[a-z][a-z0-9-]*\.(?!\*)[a-z]+>>$/);
    const excluded = plain(table.except, /^[a-z][a-z0-9-]*\.(?!\*)[a-z]+$/);
    if (call >= 0 && site && excluded) return { site: site.slice(0, -2), excluded };
  }
  throw new Error('no `host>>` filter against window.open in the build');
}

/** Whether a scriptlet replaced `window.open` in a frame. */
const guarded = (frame: Frame | Page) => frame.evaluate(() => !Function.prototype.toString.call(window.open).includes('[native code]'));

/** Serves every address: `page` holds the frames, the player holds one more. */
async function serveFrames(context: BrowserContext, page: string, frames: string[]) {
  const srcdoc = '<p>no address</p>';
  await context.route(/^https:/, (route) => {
    const url = route.request().url();
    const html = (body: string) => route.fulfill({ contentType: 'text/html', body: `<!doctype html><body>${body}` });
    if (url === page) return html([...frames.map((f) => `<iframe src="${f}"></iframe>`), `<iframe srcdoc="${srcdoc}"></iframe>`].join(''));
    if (url === PLAYER) return html(`<iframe src="${NESTED}"></iframe>`);
    return route.request().resourceType() === 'document' ? html('<p>frame</p>') : route.fulfill({ status: 200, body: '' });
  });
}

const frameAt = (page: Page, url: string) => {
  const frame = page.frames().find((f) => f.url() === url);
  if (!frame) throw new Error(`no frame at ${url}: ${page.frames().map((f) => f.url()).join(', ')}`);
  return frame;
};

/** What is guarded on a page once it has loaded and had time for its scriptlets. */
async function state(page: Page, url: string, frames: Record<string, string>) {
  await page.goto(url);
  await page.waitForTimeout(700);
  const out: Record<string, boolean> = { page: await guarded(page) };
  for (const [name, address] of Object.entries(frames)) out[name] = await guarded(frameAt(page, address));
  return out;
}

const setSites = (sw: Worker, sites: Record<string, object>) => sw.evaluate((s) => chrome.storage.local.set({ sites: s }), sites);

test('a list’s filters for the frames inside a site run there, and nowhere else', async ({ context, sw }) => {
  const { site, excluded } = findNoWindowOpen();
  const url = `https://${site}/velum-test`;
  const frames = { player: PLAYER, nested: NESTED, excluded: `https://${excluded}/velum-test`, own: `https://${site}/velum-frame`, srcdoc: 'about:srcdoc' };
  await serveFrames(context, url, [frames.player, frames.excluded, frames.own]);
  const page = await context.newPage();
  const on = { page: false, player: true, nested: true, excluded: false, own: true, srcdoc: true };
  const off = { page: false, player: false, nested: false, excluded: false, own: false, srcdoc: false };
  await expect.poll(() => state(page, url, frames)).toEqual(on);

  // “On this page” names the filter and the frames it runs in.
  const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0]!.id!, `https://${site}/*`);
  const dash = await context.newPage();
  await dash.goto(`chrome-extension://${new URL(sw.url()).host}/dashboard.html#/logger?tab=${tabId}`);
  await dash.getByRole('radio', { name: 'On this page' }).click();
  const row = dash.getByTitle(`${site}>>##+js(ubo-nowoif)`, { exact: true }).locator('..');
  await expect(row).toContainText('player.velum-frame.example, nested.velum-frame.example');
  await expect(row).not.toContainText(excluded);

  // The same player on another site is left alone.
  const elsewhere = 'https://other.velum-site.example/';
  await context.unroute(/^https:/);
  await serveFrames(context, elsewhere, [PLAYER]);
  expect(await state(page, elsewhere, { player: PLAYER, nested: NESTED })).toEqual({ page: false, player: false, nested: false });
  await context.unroute(/^https:/);
  await serveFrames(context, url, [frames.player, frames.excluded, frames.own]);

  // The site paused, at Relaxed, or with its scriptlets off: none of its frames.
  for (const settings of [{ enabled: false }, { enabled: true, profile: 'relaxed' }, { enabled: true, scriptlets: false }]) {
    await setSites(sw, { [site]: settings });
    expect(await state(page, url, frames), JSON.stringify(settings)).toEqual(off);
  }
  await dash.getByRole('button', { name: 'Scan again' }).click();
  await expect(row).toHaveCount(0);

  // A frame's own host paused: only that frame.
  await setSites(sw, { 'player.velum-frame.example': { enabled: false } });
  expect(await state(page, url, frames)).toEqual({ ...on, player: false });
});

test('frames that are empty at first go by where they are sent', async ({ context }) => {
  const { site, excluded } = findNoWindowOpen();
  const url = `https://${site}/velum-test`;
  const frames = { player: PLAYER, excluded: `https://${excluded}/velum-test` };
  await serveFrames(context, url, []);
  const page = await context.newPage();
  await expect.poll(() => state(page, url, { srcdoc: 'about:srcdoc' })).toEqual({ page: false, srcdoc: true });
  await page.evaluate(async (hosts) => {
    for (let i = 0; i < 40; i++) {
      const frame = document.createElement('iframe');
      document.body.append(frame);
      setTimeout(() => (frame.src = hosts[i % 2]!), i);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }, [frames.player, frames.excluded]);
  const at = (address: string) => Promise.all(page.frames().filter((f) => f.url() === address).map(guarded));
  expect(await at(frames.player)).toEqual(Array(20).fill(true));
  expect(await at(frames.excluded)).toEqual(Array(20).fill(false));
});

test('My filters take them, and say where they do not work', async ({ context, sw }) => {
  const dash = await context.newPage();
  await dash.goto(`chrome-extension://${new URL(sw.url()).host}/dashboard.html#/rules`);
  await dash.getByRole('textbox', { name: 'My filters' }).fill(
    [
      'site.velum-site.example>>,~nested.velum-frame.example##+js(nowoif)',
      'site.velum-site.example>>##.promo',
    ].join('\n'),
  );
  const problems = dash.getByRole('list', { name: 'Problems' });
  await expect(problems).toContainText('site.velum-site.example>> (the frames inside a site) works only in filters that name a scriptlet');
  await expect(problems).toContainText('Line 2');
  await dash.getByRole('button', { name: 'Save' }).click();
  await expect(dash.getByText('Saved', { exact: true })).toBeVisible();

  const url = 'https://site.velum-site.example/';
  await serveFrames(context, url, [PLAYER]);
  const page = await context.newPage();
  await expect.poll(() => state(page, url, { player: PLAYER, nested: NESTED, srcdoc: 'about:srcdoc' })).toEqual({
    page: false,
    player: true,
    nested: false,
    srcdoc: true,
  });
});
