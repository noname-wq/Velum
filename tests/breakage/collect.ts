/// <reference types="chrome" />
/**
 * Breakage regression suite: the browser side. Launches Chromium with or
 * without Velum and records what one page load looked like (`LoadSignals`).
 * Used by the live runner (`run.ts`) and by the offline self-check
 * (`tests/e2e/breakage-suite.spec.ts`). Callbacks passed to `sw.evaluate` and
 * `page.evaluate` run in the browser.
 */
import { chromium, type BrowserContext, type Page } from '@playwright/test';
import path from 'node:path';
import type { LoadSignals, Mode, SiteEntry } from './suite-core';

export const EXTENSION = path.resolve('.output/chrome-mv3');

/** The same window for every mode, so text length and height compare. */
const VIEWPORT = { width: 1280, height: 900 };

export interface LaunchOptions {
  extensionPath?: string;
  headless?: boolean;
  /** Extra Chromium switches (the self-check maps test hosts to a local server). */
  args?: string[];
}

/** A browser for one mode: plain Chromium for `off`, Velum at the mode's level otherwise. */
export async function launch(mode: Mode, opts: LaunchOptions = {}): Promise<BrowserContext> {
  const ext = opts.extensionPath ?? EXTENSION;
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: opts.headless ?? true,
    viewport: VIEWPORT,
    args: [
      ...(mode === 'off' ? [] : [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`]),
      ...(opts.args ?? []),
    ],
  });
  if (mode !== 'off') {
    try {
      await prepareVelum(context, mode);
    } catch (e) {
      await context.close();
      throw e;
    }
  }
  return context;
}

/** Waits until Velum has enabled its rulesets, then sets the level the mode stands for. */
async function prepareVelum(context: BrowserContext, mode: Exclude<Mode, 'off'>) {
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 20_000 }));
  await until(
    () => sw.evaluate(async () => ((await chrome.storage.local.get('engine')).engine as { enabled: string[] } | undefined)?.enabled.length ?? 0),
    (n) => n > 0,
    'Velum did not enable its rulesets',
  );
  if (mode === 'strict') {
    await sw.evaluate(async () => {
      const { settings } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...(settings as object | undefined), defaultProfile: 'strict' } });
    });
    // Dynamic rule 2 carries the Strict level's blocks.
    await until(
      () => sw.evaluate(async () => (await chrome.declarativeNetRequest.getDynamicRules()).some((r) => r.id === 2)),
      Boolean,
      'Velum did not switch to Strict',
    );
  }
  // Close the welcome page and anything else Velum opened on install.
  for (const p of context.pages()) if (!p.url().startsWith('about:')) await p.close().catch(() => {});
}

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, message: string, timeout = 20_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (ok(await read().catch(() => undefined as T))) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(message);
}

export interface LoadOptions {
  /** Navigation timeout. */
  timeout?: number;
  /** Quiet time after the load event, for late scripts and lazy content. */
  settle?: number;
  /** Where to save a viewport screenshot. */
  screenshot?: { dir: string; file: string };
  /** Called with the new page before navigating (the self-check routes its fixtures here). */
  prepare?: (page: Page) => Promise<void>;
}

/**
 * Reads the page's text length, height and key selectors. Kept as source text:
 * `tsx` would wrap named functions in a helper the page does not have.
 *
 * Some layouts keep the document as tall as the window and scroll the page in
 * an element of their own; the height is then that element's. It has to cover
 * most of the window, so a side panel never stands in for a collapsed page.
 */
const READ_PAGE = `(selectors) => {
  function visible(sel) {
    let el = null;
    try { el = document.querySelector(sel); } catch { return false; }
    if (!el || el.getClientRects().length === 0) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0;
  }
  function pageHeight() {
    let height = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
    if (height > innerHeight + 1) return height;
    for (const el of document.querySelectorAll('body, body *')) {
      if (el.scrollHeight <= height || el.clientWidth < innerWidth / 2 || el.clientHeight < innerHeight / 2) continue;
      const style = getComputedStyle(el);
      if (/auto|scroll/.test(style.overflowY) && style.visibility !== 'hidden') height = el.scrollHeight;
    }
    return height;
  }
  return {
    textLength: document.body ? document.body.innerText.length : 0,
    height: pageHeight(),
    selectors: Object.fromEntries(selectors.map((s) => [s, visible(s)])),
  };
}`;

/** Most failed requests kept per load. */
const MAX_FAILED = 300;
const MAX_ERRORS = 50;

/** Loads `site` in a new page of `context` and records what happened. */
export async function loadSite(context: BrowserContext, site: SiteEntry, opts: LoadOptions = {}): Promise<LoadSignals> {
  const timeout = opts.timeout ?? 30_000;
  const page = await context.newPage();
  const signals: LoadSignals = {
    url: site.url,
    loadMs: 0,
    textLength: 0,
    height: 0,
    selectors: {},
    pageErrors: [],
    consoleErrors: 0,
    requests: 0,
    failed: [],
  };
  page.on('pageerror', (e) => {
    if (signals.pageErrors.length < MAX_ERRORS) signals.pageErrors.push(`${e.name || 'Error'}: ${e.message}`.replace(/^Uncaught /, ''));
  });
  page.on('console', (m) => {
    if (m.type() === 'error') signals.consoleErrors++;
  });
  page.on('request', () => signals.requests++);
  page.on('requestfailed', (r) => {
    if (signals.failed.length < MAX_FAILED) {
      signals.failed.push({ url: r.url(), type: r.resourceType(), error: r.failure()?.errorText ?? 'unknown' });
    }
  });

  try {
    await opts.prepare?.(page);
    const started = Date.now();
    try {
      const response = await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout });
      if (response) signals.status = response.status();
      await page.waitForLoadState('load', { timeout: timeout / 2 }).catch(() => {});
      signals.loadMs = Date.now() - started;
      // Let late scripts, lazy content and Velum's cosmetic filters settle.
      await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
      await page.waitForTimeout(opts.settle ?? 2_000);
    } catch (e) {
      signals.loadMs = Date.now() - started;
      signals.error = firstLine(e);
    }
    signals.finalUrl = page.url();

    if (!signals.error) {
      try {
        const facts = (await page.evaluate(`(${READ_PAGE})(${JSON.stringify(site.selectors ?? [])})`)) as Pick<
          LoadSignals,
          'textLength' | 'height' | 'selectors'
        >;
        Object.assign(signals, facts);
      } catch (e) {
        signals.error = `page could not be read: ${firstLine(e)}`;
      }
    }
    if (opts.screenshot) {
      const file = opts.screenshot.file;
      await page
        .screenshot({ path: path.join(opts.screenshot.dir, file), timeout: 10_000, animations: 'disabled' })
        .then(() => (signals.screenshot = file), () => {});
    }
  } finally {
    await page.close().catch(() => {});
  }
  return signals;
}

function firstLine(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.split('\n')[0]!.slice(0, 300);
}
