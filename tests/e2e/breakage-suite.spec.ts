// Offline self-check of the breakage regression suite (`npm run test:breakage`):
// its browser side and comparison run against routed fixture pages, so the
// live runner keeps telling a page Velum broke from one it did not.
import type { BrowserContext, Page } from '@playwright/test';
import { launch, loadSite } from '../breakage/collect';
import { compareLoads, loadProblem, MIN_HEIGHT, type SiteEntry } from '../breakage/suite-core';
import { expect, test } from './fixtures';

const ORIGIN = 'https://www.bbc.com';
// Blocked by the ad lists' host rule.
const AD_SCRIPT = 'https://securepubads.g.doubleclick.net/pagead/velum-suite.js';
const ARTICLE = `<main id="story">${'<p>Velum keeps the story readable while it removes ads and trackers. </p>'.repeat(40)}</main>`;

const HEADER = `<header>${'<a href="/">Section</a> '.repeat(40)}</header>`;

const PAGES: Record<string, string> = {
  // A page that works without the ad script.
  '/velum-suite-clean': `<!doctype html><html><body><h1>Clean</h1>${HEADER}${ARTICLE}
    <script src="${AD_SCRIPT}"></script></body></html>`,
  // A page that renders its story through the ad script, so blocking it breaks the page.
  '/velum-suite-broken': `<!doctype html><html><body><h1>Broken</h1>${HEADER}<div id="root"></div>
    <script src="${AD_SCRIPT}"></script>
    <script>document.getElementById('root').innerHTML = velumRender();</script></body></html>`,
  // A page with two layouts: the document scrolls with the ad script, an element of its own without it.
  '/velum-suite-scroller': `<!doctype html><html><head><style>
    .own body { margin: 0; height: 100vh; overflow: hidden } .own #page { height: 100%; overflow-y: scroll }
    </style></head><body><script src="${AD_SCRIPT}"></script>
    <script>if (!window.velumRender) document.documentElement.className = 'own';</script>
    <div id="page"><h1>Scroller</h1>${HEADER}${ARTICLE}</div></body></html>`,
  // A page that collapses without the ad script and leaves only a scrolling side panel.
  '/velum-suite-panel': `<!doctype html><html><head><style>
    #panel { position: fixed; top: 0; right: 0; width: 300px; height: 100vh; overflow-y: scroll }
    .gone #tall { display: none }
    </style></head><body><script src="${AD_SCRIPT}"></script>
    <script>if (!window.velumRender) document.documentElement.className = 'gone';</script>
    <h1>Panel</h1>${HEADER}<div id="tall" style="height: 3000px"></div><div id="panel">${ARTICLE}</div></body></html>`,
};

async function route(page: Page) {
  await page.route('**/*', (r) => {
    const url = new URL(r.request().url());
    const body = url.origin === ORIGIN ? PAGES[url.pathname] : undefined;
    if (body) return r.fulfill({ contentType: 'text/html', body });
    if (r.request().url() === AD_SCRIPT) {
      return r.fulfill({ contentType: 'text/javascript', body: `window.velumRender = () => ${JSON.stringify(ARTICLE)};` });
    }
    return r.fulfill({ status: 404, body: '' });
  });
}

const site = (path: string, selectors: string[]): SiteEntry => ({ id: path.slice(1), url: ORIGIN + path, category: 'news', selectors });

test.describe('breakage suite self-check', () => {
  let reference: BrowserContext;
  test.beforeAll(async () => {
    reference = await launch('off');
  });
  test.afterAll(async () => {
    await reference?.close();
  });

  test('a page Velum leaves working has no findings', async ({ context, sw }) => {
    void sw;
    const s = site('/velum-suite-clean', ['#story']);
    const opts = { prepare: route, settle: 300, timeout: 10_000 };
    const ref = await loadSite(reference, s, opts);
    const velum = await loadSite(context, s, opts);
    expect(loadProblem(ref)).toBeNull();
    expect(ref.selectors).toEqual({ '#story': true });
    expect(velum.failed).toContainEqual({ url: AD_SCRIPT, type: 'script', error: 'net::ERR_BLOCKED_BY_CLIENT' });
    expect(compareLoads(s, ref, velum)).toEqual([]);
  });

  test('a page that scrolls in an element of its own has not collapsed', async ({ context, sw }) => {
    void sw;
    const s = site('/velum-suite-scroller', ['#story']);
    const opts = { prepare: route, settle: 300, timeout: 10_000 };
    const ref = await loadSite(reference, s, opts);
    const velum = await loadSite(context, s, opts);
    expect(ref.height).toBeGreaterThan(MIN_HEIGHT);
    expect(velum.height).toBeGreaterThan(MIN_HEIGHT);
    expect(compareLoads(s, ref, velum)).toEqual([]);
  });

  test('a scrolling side panel does not hide a collapsed page', async ({ context, sw }) => {
    void sw;
    const s = site('/velum-suite-panel', []);
    const opts = { prepare: route, settle: 300, timeout: 10_000 };
    const ref = await loadSite(reference, s, opts);
    const velum = await loadSite(context, s, opts);
    expect(compareLoads(s, ref, velum).map((f) => f.kind)).toEqual(['layout-collapsed']);
  });

  test('a page that needs a blocked script is reported broken', async ({ context, sw }) => {
    void sw;
    const s = site('/velum-suite-broken', ['#story']);
    const opts = { prepare: route, settle: 300, timeout: 10_000 };
    const ref = await loadSite(reference, s, opts);
    const velum = await loadSite(context, s, opts);
    expect(loadProblem(ref)).toBeNull();
    expect(ref.pageErrors).toEqual([]);
    expect(velum.pageErrors).toEqual([expect.stringMatching(/^ReferenceError: velumRender is not defined/)]);
    const kinds = compareLoads(s, ref, velum).map((f) => f.kind);
    expect(kinds).toEqual(['content-missing', 'selector-missing', 'layout-collapsed', 'missing-script']);
  });
});
