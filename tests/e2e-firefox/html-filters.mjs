// HTML filters (`##^`) in a real Firefox: elements must be gone before the page's own scripts run,
// and every other byte must arrive as the server sent it.
import http from 'node:http';
import { checks, EXT_ORIGIN, launchFirefox, sleep } from './firefox.mjs';

const HOST = 'html.velum-test.org';
const REMOVED = '<script class="x" data-n=1>window.ran = ["removed"]; /* adblock-wall */</script>';
/** Odd but valid markup that writing the page out again would change. */
const page = (removed) => `<!DOCTYPE html>
<HTML lang=en><head><title>t</title>
${removed}<script>window.ran = [...(window.ran ?? []), 'kept']; window.scripts = document.scripts.length;</script>
<noscript><img src="/pixel.gif"></noscript><meta name="late" content='x'></head>
<body  class = a><p>One<p>Two &nbsp; caf\u00e9<table><tr><td>cell</table><br/></body></HTML>
<!-- end -->`;
const FILTERS = [
  `${HOST}##^script:has-text(adblock-wall)`,
  `${HOST}##^meta[http-equiv="refresh"]`,
  `${HOST}##^responseheader(refresh)`,
  `${HOST}##^.nothing-here`,
].join('\n');
const latin1 = (s) => Buffer.from(s, 'latin1');
const answers = {
  '/': [{ 'content-type': 'text/html; charset=utf-8' }, page(REMOVED)],
  '/kept': [{ 'content-type': 'text/html; charset=utf-8' }, page('')],
  '/latin1': [{ 'content-type': 'text/html' }, latin1(page(`<meta charset="iso-8859-1">${REMOVED}`))],
  '/refresh': [{ 'content-type': 'text/html' }, '<!doctype html><title>stay</title><meta http-equiv="refresh" content="0; url=/away"><p>here'],
  '/header': [{ 'content-type': 'text/html', refresh: '0; url=/away' }, '<!doctype html><title>stay</title><p>here'],
  '/away': [{ 'content-type': 'text/html' }, '<!doctype html><title>away</title>'],
  '/frame': [{ 'content-type': 'text/html' }, `<!doctype html><title>f</title><iframe src="http://${HOST}/"></iframe>`],
  '/text': [{ 'content-type': 'text/plain' }, REMOVED],
};
const proxy = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (pathname === '/slow') {
    // A page that keeps sending: it is held until it ends.
    res.writeHead(200, { 'content-type': 'text/html' });
    res.write('<!doctype html><title>slow</title>');
    return void setTimeout(() => res.end(`${REMOVED}<script>window.ran = [...(window.ran ?? []), 'kept']</script>`), 1500);
  }
  const [headers, body] = answers[pathname] ?? [{ 'content-type': 'text/html' }, ''];
  res.writeHead(200, headers).end(body);
});
await new Promise((r) => proxy.listen(0, '127.0.0.1', r));

const { check, finish } = checks();
let firefox;
try {
  firefox = await launchFirefox({ proxyPort: proxy.address().port, bidiPort: process.env.VELUM_FIREFOX_PORT ?? '9340' });
  const { send, ext, extTab, tab } = firefox;
  const read = async (expression, context = tab) =>
    JSON.parse((await send('script.evaluate', { expression: `JSON.stringify(${expression})`, target: { context }, awaitPromise: true })).result.value ?? 'null');
  const open = async (path) => {
    await send('browsingContext.navigate', { context: tab, url: `http://${HOST}${path}`, wait: 'complete' });
    await sleep(400);
  };
  const HTML = `document.documentElement.outerHTML`;

  await open('/');
  check('without filters the script runs', (await read('window.ran')).join() === 'removed,kept');

  // My filters, saved from the editor as a user does.
  await send('browsingContext.navigate', { context: extTab, url: `${EXT_ORIGIN}/dashboard.html#/rules`, wait: 'complete' });
  await ext(`const { userFilters } = await browser.storage.local.get('userFilters');
    await browser.storage.local.set({ userFilters: { enabled: true, subscriptions: [], ...userFilters, text: ${JSON.stringify(FILTERS)} } });`);
  let data = null;
  for (let t = 0; t < 40 && !data?.html; t++) {
    await sleep(250);
    data = JSON.parse((await ext(`return JSON.stringify((await browser.storage.local.get('userFilterData:mine'))['userFilterData:mine']?.data ?? null);`)).value);
  }
  check('My filters compile HTML filters', data?.html?.[HOST]?.length === 4 && data.problemCount === 0, JSON.stringify(data?.html));
  await sleep(1000);

  await open('/');
  check('a matched script is gone before any script runs', (await read('window.ran')).join() === 'kept' && (await read('window.scripts')) === 1);
  const filtered = await read(HTML);
  const { value: tabId } = await ext(`return (await browser.tabs.query({ url: '*://${HOST}/*' }))[0].id;`);
  const noted = JSON.parse((await ext(`return JSON.stringify((await browser.storage.session.get('html:${tabId}'))['html:${tabId}'] ?? []);`)).value);
  check('the request log is told what was removed', noted.length === 1 && noted[0].count === 1 && noted[0].rulesetId === 'user-mine' && noted[0].filter === `${HOST}##^script:has-text(adblock-wall)`, JSON.stringify(noted));
  await open('/kept');
  check('the rest of the page is untouched', filtered === (await read(HTML)));
  const gone = (await ext(`return JSON.stringify(await browser.storage.session.get('html:${tabId}'));`)).value;
  check('a new page starts a new record', gone === '{}', gone);

  await open('/latin1');
  check('a page in another encoding keeps it', (await read('document.characterSet')) === 'windows-1252' && (await read('document.body.textContent')).includes('caf\u00e9') && (await read('window.ran')).join() === 'kept');
  await open('/slow');
  check('a page that arrives in parts is filtered as a whole', (await read('window.ran')).join() === 'kept' && (await read('document.title')) === 'slow');
  await open('/refresh');
  await sleep(800);
  check('a refresh tag is removed', (await read('document.title')) === 'stay');
  await open('/header');
  await sleep(800);
  check('a refresh header is removed', (await read('document.title')) === 'stay');
  await open('/text');
  check('other kinds of files pass as they are', (await read('document.body.textContent')).trim() === REMOVED);

  await send('browsingContext.navigate', { context: tab, url: 'http://top.velum-test.org/frame', wait: 'complete' });
  await sleep(400);
  const { contexts } = await send('browsingContext.getTree', { root: tab });
  check('frames are filtered too', (await read('window.ran', contexts[0].children[0].context)).join() === 'kept');

  // “On this page” of the request log.
  await open('/');
  await send('browsingContext.navigate', { context: extTab, url: `${EXT_ORIGIN}/dashboard.html#/logger?tab=${tabId}`, wait: 'complete' });
  await sleep(1500);
  await ext(`[...document.querySelectorAll('[role=radio]')].find((b) => b.textContent.includes('On this page')).click();`);
  await sleep(1500);
  const row = (await ext(`return document.querySelector('[data-kind=html]')?.innerText ?? '';`)).value;
  check('“On this page” shows it', row.includes('adblock-wall'), row.replace(/\s+/g, ' '));

  const setSite = async (site) => {
    await ext(`await browser.storage.local.set({ sites: ${JSON.stringify(site)} });`);
    await sleep(1500);
  };
  for (const [name, site] of [['paused', { enabled: false }], ['Relaxed', { enabled: true, profile: 'relaxed' }], ['element hiding off', { enabled: true, cosmetics: false }]]) {
    await setSite({ [HOST]: site });
    await open('/');
    check(`the page is left alone: ${name}`, (await read('window.ran')).join() === 'removed,kept');
  }
} catch (err) {
  console.error('ERROR', err);
  check('run', false);
} finally {
  await firefox?.close();
  proxy.close();
}
finish();
