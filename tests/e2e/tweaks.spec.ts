/// <reference types="chrome" />
import type { Page, Worker } from '@playwright/test';
import { expect, test } from './fixtures';
import { serve } from './helpers';

const YOUTUBE = 'https://www.youtube.com/velum-tweaks-test';
const OTHER = 'https://tweaks.velum.test/article';

/**
 * One second of silent 8 kHz mono WAV, so media can start without the network.
 * Played by a muted video element: Chromium lets only those autoplay.
 */
function silentWav(): string {
  const samples = 8000;
  const b = Buffer.alloc(44 + samples);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + samples, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24);
  b.writeUInt32LE(8000, 28);
  b.writeUInt16LE(1, 32);
  b.writeUInt16LE(8, 34);
  b.write('data', 36);
  b.writeUInt32LE(samples, 40);
  b.fill(128, 44);
  return `data:audio/wav;base64,${b.toString('base64')}`;
}

const YOUTUBE_PAGE = `<!doctype html><html><body>
  <ytd-reel-shelf-renderer id="shorts" style="display:block">Shorts shelf</ytd-reel-shelf-renderer>
  <ytd-rich-item-renderer id="short" style="display:block"><a href="/shorts/abc">A short</a></ytd-rich-item-renderer>
  <ytd-rich-item-renderer id="video" style="display:block"><a href="/watch?v=abc">A video</a></ytd-rich-item-renderer>
</body></html>`;

const MEDIA_PAGE = `<!doctype html><html><body>
  <video id="media" loop muted src="${silentWav()}"></video>
  <button id="play" onclick="document.getElementById('media').play()">Play</button>
  <script>
    window.started = 0;
    const media = document.getElementById('media');
    media.addEventListener('play', () => window.started++);
    media.play().catch(() => {});
  </script>
</body></html>`;

const setTweaks = (sw: Worker, tweaks: string[]) =>
  sw.evaluate(async (t) => {
    const settings = ((await chrome.storage.local.get('settings')).settings ?? {}) as Record<string, unknown>;
    await chrome.storage.local.set({ settings: { ...settings, tweaks: t } });
  }, tweaks);

const display = (page: Page, sel: string) => page.locator(sel).evaluate((el) => getComputedStyle(el).display);

test('filter tweaks hide elements on their site and run their scriptlets everywhere', async ({ context, sw }) => {
  const page = await context.newPage();
  await serve(page, YOUTUBE, YOUTUBE_PAGE);
  await page.goto(YOUTUBE);
  expect(await display(page, '#shorts')).toBe('block');
  expect(await page.evaluate(async () => typeof (await Notification.requestPermission()))).toBe('string');

  await setTweaks(sw, ['youtube-shorts', 'push-prompts']);
  await expect
    .poll(async () => {
      await page.reload();
      return display(page, '#shorts');
    })
    .toBe('none');
  expect(await display(page, '#short')).toBe('none');
  expect(await display(page, '#video')).toBe('block');
  // The page can no longer ask for notifications: the request settles without a prompt.
  expect(await page.evaluate(async () => typeof (await Notification.requestPermission()))).toBe('object');

  // The request log's page activity names the tweak behind the hidden elements.
  const ui = await context.newPage();
  const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'https://www.youtube.com/*' }))[0]!.id!);
  await ui.goto(`chrome-extension://${new URL(sw.url()).host}/dashboard.html#/logger?tab=${tabId}`);
  await ui.getByRole('radio', { name: 'On this page' }).click();
  await expect(ui.getByText('Site tweak: Hide Shorts').first()).toBeVisible();

  // Off on paused sites.
  await sw.evaluate(() => chrome.storage.local.set({ sites: { 'www.youtube.com': { enabled: false } } }));
  await expect
    .poll(async () => {
      await page.reload();
      return display(page, '#shorts');
    })
    .toBe('block');
});

test('stops media a page starts on its own, but not what the user plays', async ({ context, sw }) => {
  await setTweaks(sw, ['autoplay']);
  await expect
    .poll(() => sw.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts({ ids: ['velum-tweak-autoplay'] })).length))
    .toBe(1);
  const page = await context.newPage();
  await serve(page, OTHER, MEDIA_PAGE);
  await page.goto(OTHER);
  await expect.poll(() => page.evaluate(() => (window as unknown as { started: number }).started)).toBeGreaterThan(0);
  await expect.poll(() => page.locator('#media').evaluate((m: HTMLMediaElement) => m.paused)).toBe(true);

  await page.click('#play');
  await expect.poll(() => page.locator('#media').evaluate((m: HTMLMediaElement) => m.paused)).toBe(false);

  // Switched off, the script is unregistered.
  await setTweaks(sw, []);
  await expect
    .poll(() => sw.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts({ ids: ['velum-tweak-autoplay'] })).length))
    .toBe(0);
});

test('the Site tweaks page and the popup switch tweaks', async ({ context, sw }) => {
  const base = `chrome-extension://${new URL(sw.url()).host}`;
  const ui = await context.newPage();
  await ui.goto(`${base}/dashboard.html#/tweaks`);
  await ui.getByRole('switch', { name: 'Hide comments' }).click();
  await ui.getByRole('switch', { name: 'Hide “open in app” banners' }).click();
  await expect
    .poll(() => sw.evaluate(async () => (await chrome.storage.local.get(['settings', 'lists'])) as Record<string, { tweaks?: string[] } & Record<string, boolean>>))
    .toMatchObject({ settings: { tweaks: ['youtube-comments'] }, lists: { 'adguard-mobile-app': true } });

  // The popup lists the tweaks of the site in the tab.
  const page = await context.newPage();
  await serve(page, YOUTUBE, YOUTUBE_PAGE);
  await page.goto(YOUTUBE);
  const tabId = await sw.evaluate(async () => (await chrome.tabs.query({ url: 'https://www.youtube.com/*' }))[0]!.id!);
  const popup = await context.newPage();
  await popup.addInitScript(
    ([id, url]) => {
      chrome.tabs.query = (async () => [{ id, url }]) as unknown as typeof chrome.tabs.query;
    },
    [tabId, YOUTUBE] as const,
  );
  await popup.goto(`${base}/popup.html`);
  await expect(popup.getByText('YouTube tweaks')).toBeVisible();
  await expect(popup.getByRole('switch', { name: 'Hide comments' })).toBeChecked();
  await popup.getByRole('switch', { name: 'Hide Shorts' }).click();
  await expect(popup.getByRole('button', { name: 'Reload to apply' })).toBeVisible();
  await expect
    .poll(() => sw.evaluate(async () => ((await chrome.storage.local.get('settings')).settings as { tweaks: string[] }).tweaks))
    .toEqual(['youtube-shorts', 'youtube-comments']);
});
