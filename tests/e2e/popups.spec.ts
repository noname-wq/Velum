import type { BrowserContext, Page, Worker } from '@playwright/test';
import type { SourcedPopupRule } from '../../src/engine/popups-core';
import type { TabLog } from '../../src/engine/request-log-core';
import { expect, test } from './fixtures';
import { DEFAULT_RULESETS, readJson } from './helpers';

const PAGE_BLOCKS = new Set(
  DEFAULT_RULESETS.flatMap((id) => readJson<{ condition: { resourceTypes?: string[]; requestDomains?: string[] } }[]>(`rulesets/${id}.json`))
    .filter((r) => r.condition.resourceTypes?.includes('main_frame'))
    .flatMap((r) => r.condition.requestDomains ?? []),
);
/** A host whose tabs EasyList closes wherever they come from, and that no list blocks as a page. */
const AD_HOST = readJson<SourcedPopupRule[]>('popups/ads-easylist.json')
  .filter(({ rule }) => rule.action.type === 'block' && Object.keys(rule.condition).sort().join() === 'requestDomains,resourceTypes')
  .flatMap(({ rule }) => rule.condition.requestDomains as string[])
  .find((h) => !PAGE_BLOCKS.has(h))!;
const AD = `https://${AD_HOST}/land`;
const FINE = 'https://fine.velum-test.org/';
const OPENER = 'https://opener.velum-test.org/';

// The first request of a tab opened with the middle button is out before Playwright can answer it: keep it
// from the real ad server, which may not answer at all. That tab shows the browser's error page instead.
test.use({ offlineHosts: [AD_HOST] });

/** Never finishes in time: pages with it are still loading when they are used. */
const HANG = '<script src="/hang.js"></script>';
const OPENER_BODY = `<!doctype html><title>o</title>
<button id="ad" onclick="window.open('${AD}')">ad</button>
<button id="noopener" onclick="window.open('${AD}', '_blank', 'noopener')">ad without opener</button>
<button id="blank" onclick="const w = window.open('about:blank'); setTimeout(() => { w.location = '${AD}'; }, 300)">blank, then ad</button>
<button id="script" onclick="window.open('https://hop.velum-test.org/')">page that goes to an ad</button>
<button id="inline" onclick="window.open('https://hop.velum-test.org/inline.html')">page that goes to an ad while loading</button>
<button id="fine" onclick="window.open('${FINE}')">ordinary tab</button>
<a id="link" href="${AD}" target="_blank">link to the ad</a>
<a id="other" href="${FINE}" target="_blank" onclick="window.open('${AD}')">link that also opens an ad</a>`;
const PAGES: Record<string, string> = {
  [OPENER]: OPENER_BODY,
  [`${OPENER}loading.html`]: OPENER_BODY + HANG,
  'https://hop.velum-test.org/inline.html': `<!doctype html><title>h</title><script>location.href = '${AD}'</script>${HANG}`,
  'https://hop.velum-test.org/': `<!doctype html><title>h</title><script>setTimeout(() => { location.href = '${AD}'; }, 500)</script>`,
};

async function openOpener(context: BrowserContext): Promise<Page> {
  await context.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.endsWith('/hang.js')) {
      await new Promise((r) => setTimeout(r, 8000));
      return route.fulfill({ contentType: 'text/javascript', body: '' }).catch(() => {});
    }
    return route.fulfill({ contentType: 'text/html', body: PAGES[url] ?? '<!doctype html><title>p</title>' });
  });
  const page = await context.newPage();
  await page.goto(OPENER);
  return page;
}

/** Clicks an element of the opener; the addresses of the tabs left open by it (closed again). */
async function opens(page: Page, selector: string, button: 'left' | 'middle' = 'left'): Promise<string[]> {
  const context = page.context();
  const had = new Set(context.pages());
  await page.click(selector, { button });
  await page.waitForTimeout(2000);
  const left = context.pages().filter((p) => !had.has(p));
  const urls = left.map((p) => p.url());
  await Promise.all(left.map((p) => p.close()));
  await page.bringToFront();
  return urls;
}

const setSites = async (sw: Worker, sites: Record<string, unknown>) => {
  await sw.evaluate((s) => chrome.storage.local.set({ sites: s }), sites);
  await new Promise((r) => setTimeout(r, 800));
};

test('closes tabs that pages open to addresses of $popup filters', async ({ context, sw }) => {
  const page = await openOpener(context);
  expect(await opens(page, '#ad')).toEqual([]);
  expect(await opens(page, '#noopener')).toEqual([]);
  expect(await opens(page, '#blank')).toEqual([]);
  expect(await opens(page, '#script')).toEqual([]);
  expect(await opens(page, '#inline')).toEqual([]);
  expect(await opens(page, '#fine')).toEqual([FINE]);

  const log = await sw.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url: `${url}*` });
    const key = `log:${tab!.id}`;
    return (await chrome.storage.session.get(key))[key];
  }, OPENER) as TabLog;
  const closed = log.entries.filter((e) => e.rule?.popup);
  expect(closed.map((e) => [e.url, e.outcome, e.rule!.rulesetId])).toEqual(Array(5).fill([AD, 'blocked', 'ads-easylist']));
  expect(closed[0]!.rule!.popup).toBe(`||${AD_HOST}^$popup`);
});

test('keeps tabs the user asked for', async ({ context, sw }) => {
  const page = await openOpener(context);
  expect(await opens(page, '#link')).toEqual([AD]);
  expect(await opens(page, '#link', 'middle')).toEqual(['chrome-error://chromewebdata/']);
  expect(await opens(page, '#other')).toEqual([FINE]);
  await page.goto(`${OPENER}loading.html`, { waitUntil: 'commit' });
  expect(await opens(page, '#link')).toEqual([AD]);
  await page.goto(OPENER);

  const site = new URL(OPENER).hostname;
  await setSites(sw, { [site]: { enabled: true, allow: [AD_HOST] } });
  expect(await opens(page, '#ad')).toEqual([AD]);
  await setSites(sw, { [site]: { enabled: false } });
  expect(await opens(page, '#ad')).toEqual([AD]);
  await setSites(sw, {});
  expect(await opens(page, '#ad')).toEqual([]);
});
