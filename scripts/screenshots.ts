/**
 * Captures README screenshots from the design preview (demo data) of the
 * production build. Run `npm run build` first.
 *
 *   npm run screenshots   →  docs/screenshots/*.png
 */
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';

const ROOT = path.resolve(import.meta.dirname, '..');
const BUILD = path.join(ROOT, '.output/chrome-mv3');
const OUT = path.join(ROOT, 'docs/screenshots');
const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.json': 'application/json',
};

const server = createServer(async (req, res) => {
  const file = path.join(BUILD, decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname));
  if (!file.startsWith(BUILD)) return void res.writeHead(403).end();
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

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();

async function shot(name: string, url: string, theme: 'light' | 'dark', size: { width: number; height: number }) {
  const page = await browser.newPage({ viewport: size, deviceScaleFactor: 2, colorScheme: theme });
  await page.addInitScript((t) => localStorage.setItem('velum:settings', JSON.stringify({ theme: t })), theme);
  await page.goto(`${base}/${url}`);
  await page.waitForTimeout(900); // let counters finish animating
  const target = url.startsWith('popup') ? page.locator('main') : page;
  await target.screenshot({ path: path.join(OUT, `${name}.png`) });
  console.log(`docs/screenshots/${name}.png`);
  await page.close();
}

await shot('popup-light', 'popup.html', 'light', { width: 360, height: 640 });
await shot('popup-dark', 'popup.html', 'dark', { width: 360, height: 640 });
await shot('dashboard-overview', 'dashboard.html#/overview', 'light', { width: 1280, height: 800 });
await shot('dashboard-welcome', 'dashboard.html#/welcome', 'light', { width: 1280, height: 800 });
await shot('dashboard-lists', 'dashboard.html#/lists', 'dark', { width: 1280, height: 800 });
await shot('dashboard-insights', 'dashboard.html#/insights', 'light', { width: 1280, height: 800 });
await shot('dashboard-request-log', 'dashboard.html#/logger', 'light', { width: 1280, height: 800 });
await shot('devtools-panel', 'devtools-panel.html', 'dark', { width: 1100, height: 560 });

await browser.close();
server.close();
