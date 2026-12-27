/**
 * Store images for the Chrome Web Store, Microsoft Edge Add-ons and Firefox
 * Add-ons, in English, from the design preview (demo data) of the
 * production build. Run `npm run build` first.
 *
 *   npm run store:images  →  store/images/*.png
 *
 * Every image has the exact size the stores ask for: screenshots 1280×800, the
 * small promo tile 440×280, the marquee tile 1400×560 and Edge's 300×300 logo.
 * Captions are store copy and live here, beside the listing text in `store/`.
 */
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Browser } from '@playwright/test';

const ROOT = path.resolve(import.meta.dirname, '..');
const BUILD = path.join(ROOT, '.output/chrome-mv3');
const OUT = path.join(ROOT, 'store/images');
const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

type Theme = 'light' | 'dark';

interface Shot {
  file: string;
  page: string;
  theme: Theme;
  title: string;
  text: string;
}

const TAGLINE = 'Calm, fast, privacy-first blocking';

const SHOTS: Shot[] = [
  {
    file: 'screenshot-1-popup',
    page: 'popup.html',
    theme: 'light',
    title: 'Ads, trackers and annoyances, gone',
    text: 'Pause a site, pick how strict to be, or let “Fix this site” find what broke it. One click away.',
  },
  {
    file: 'screenshot-2-overview',
    page: 'dashboard.html#/overview',
    theme: 'light',
    title: 'Calm by design',
    text: 'What Velum blocked, at a glance. No upsells, no “acceptable ads”, no telemetry.',
  },
  {
    file: 'screenshot-3-request-log',
    page: 'dashboard.html#/logger',
    theme: 'light',
    title: 'Know why',
    text: 'Every blocked request, with the filter and the list behind it.',
  },
  {
    file: 'screenshot-4-privacy-report',
    page: 'dashboard.html#/insights',
    theme: 'light',
    title: 'Your week in privacy',
    text: 'Which companies tried to follow you, worked out on your device and never sent anywhere.',
  },
  {
    file: 'screenshot-5-lists',
    page: 'dashboard.html#/lists',
    theme: 'dark',
    title: 'Yours to tune',
    text: 'Filter lists, your own filters and site tweaks, in light or dark.',
  },
];

const server = createServer(async (req, res) => {
  const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
  const file = pathname === '/logo.svg' ? path.join(ROOT, 'assets/logo.svg') : path.join(BUILD, pathname);
  if (!file.startsWith(BUILD) && pathname !== '/logo.svg') return void res.writeHead(403).end();
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const { port } = server.address() as { port: number };
const base = `http://127.0.0.1:${port}`;

// The design tokens and fonts of the build, so compositions use the same colours.
const stylesheet = /<link rel="stylesheet"[^>]* href="(\/assets\/[^"]+\.css)"/.exec(await readFile(path.join(BUILD, 'dashboard.html'), 'utf8'))?.[1];
if (!stylesheet) throw new Error('Build the extension first: npm run build');

const browser: Browser = await chromium.launch();

/** A page of the build, captured at twice the size it is shown at. */
async function capture(url: string, theme: Theme, size: { width: number; height: number }) {
  const page = await browser.newPage({
    viewport: size,
    deviceScaleFactor: 2,
    colorScheme: theme,
    locale: 'en-US',
  });
  await page.addInitScript(
    (t) => localStorage.setItem('velum:settings', JSON.stringify({ theme: t, language: 'en' })),
    theme,
  );
  await page.goto(`${base}/${url}`);
  await page.waitForTimeout(900); // let counters finish animating
  const target = url.startsWith('popup') ? page.locator('main') : page;
  const png = await target.screenshot();
  await page.close();
  return `data:image/png;base64,${png.toString('base64')}`;
}

/** Renders a composition at exactly `width`×`height` CSS pixels. */
async function compose(out: string, width: number, height: number, theme: Theme, body: string, transparent = false) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1, colorScheme: theme });
  await page.goto(`${base}/__compose`).catch(() => {}); // the server's origin, so the stylesheet and logo load
  await page.setContent(
    `<!doctype html><html data-theme="${theme}"><head><link rel="stylesheet" href="${base}${stylesheet}">
    <style>
      html, body { margin: 0; width: ${width}px; height: ${height}px; overflow: hidden; }
      body { font-family: var(--default-font-family); color: var(--v-fg);
        background: radial-gradient(120% 90% at 0% 0%, var(--v-brand-soft), var(--v-bg) 60%); }
      .shot { border-radius: 14px; box-shadow: var(--v-shadow), 0 24px 60px oklch(0.2 0.05 285 / 0.18);
        border: 1px solid var(--v-line); display: block; }
      .brand { background: linear-gradient(135deg, var(--v-brand), var(--v-brand-strong)); color: var(--v-on-brand); }
      h1 { margin: 0; font-weight: 650; letter-spacing: -0.02em; line-height: 1.1; }
      p { margin: 0; color: var(--v-muted); line-height: 1.45; }
      ${transparent ? 'body { background: none; }' : ''}
    </style></head><body>${body}</body></html>`,
  );
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: out, omitBackground: transparent });
  await page.close();
  console.log(path.relative(ROOT, out));
}

const logo = (size: number) => `<img src="${base}/logo.svg" width="${size}" height="${size}" alt="">`;

await mkdir(OUT, { recursive: true });
for (const shot of SHOTS) {
  const out = path.join(OUT, `${shot.file}.png`);
  if (shot.page.startsWith('popup')) {
    const img = await capture(shot.page, shot.theme, { width: 360, height: 640 });
    await compose(out, 1280, 800, shot.theme, `
      <div style="display:flex;align-items:center;gap:72px;height:100%;padding:0 96px;box-sizing:border-box">
        <div style="flex:1;display:flex;flex-direction:column;gap:22px">
          <div style="display:flex;align-items:center;gap:14px">${logo(48)}<span style="font-size:28px;font-weight:650">Velum</span></div>
          <h1 style="font-size:52px">${shot.title}</h1>
          <p style="font-size:22px">${shot.text}</p>
        </div>
        <img class="shot" src="${img}" style="width:360px">
      </div>`);
  } else {
    const img = await capture(shot.page, shot.theme, { width: 1280, height: 800 });
    await compose(out, 1280, 800, shot.theme, `
      <div style="padding:44px 96px 0;display:flex;flex-direction:column;gap:10px;height:150px;box-sizing:border-box">
        <h1 style="font-size:38px">${shot.title}</h1>
        <p style="font-size:20px">${shot.text}</p>
      </div>
      <img class="shot" src="${img}" style="width:1088px;margin:12px auto 0">`);
  }
}

await compose(path.join(OUT, 'promo-small-440x280.png'), 440, 280, 'light', `
  <div class="brand" style="height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;text-align:center;padding:0 28px">
    ${logo(84)}
    <div style="font-size:38px;font-weight:650;letter-spacing:-0.02em">Velum</div>
    <div style="font-size:16px;opacity:0.9">${TAGLINE}</div>
  </div>`);

const popup = await capture('popup.html', 'light', { width: 360, height: 640 });
await compose(path.join(OUT, 'promo-marquee-1400x560.png'), 1400, 560, 'light', `
  <div class="brand" style="height:100%;display:flex;align-items:center;gap:80px;padding:0 110px;box-sizing:border-box;overflow:hidden">
    <div style="flex:1;display:flex;flex-direction:column;gap:20px">
      <div style="display:flex;align-items:center;gap:20px">${logo(88)}<span style="font-size:64px;font-weight:650;letter-spacing:-0.02em">Velum</span></div>
      <div style="font-size:28px;opacity:0.92;line-height:1.3">${TAGLINE}</div>
    </div>
    <img class="shot" src="${popup}" style="width:340px;margin-top:150px;border:none">
  </div>`);

await compose(path.join(OUT, 'logo-300.png'), 300, 300, 'light', logo(300), true);

await browser.close();
server.close();
