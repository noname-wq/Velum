// `$replace` and `$redirect-rule` filters in a real Firefox: responses are edited before the page
// reads them, and a blocked request gets the resource a filter names. (`$cname`: see `run.mjs`.)
import http from 'node:http';
import { checks, EXT_ORIGIN, launchFirefox, sleep } from './firefox.mjs';

const HOST = 'mod.velum-test.org';
const FILTERS = [
  `||${HOST}/app.js$script,replace=/adsOn = true/adsOn = false/`,
  `||${HOST}/api$xhr,replace=/"adSlots"/"no_ads"/`,
  `||${HOST}/$doc,replace=/<b>wall<\\/b>/<i>gone<\\/i>/`,
  `${HOST}##^script:has-text(adblock-wall)`,
  `||${HOST}/latin1.js$script,replace=/shown/hidden/`,
  // Blocked, with a resource; blocked, without one; not blocked at all.
  `||blocked.velum-test.org^$script`,
  `*$script,domain=${HOST},redirect-rule=noopjs`,
  `||blocked.velum-test.org/plain.js$script,redirect-rule=none:10`,
].join('\n');
const SUBSCRIPTION = `||${HOST}/app.js$script,replace=/adsOn = false/adsOn = "subscribed"/\n||${HOST}/never^\n`;
const script = (name, host = HOST) => `<script src="http://${host}/${name}" onload="log.push('${name} loaded')" onerror="log.push('${name} failed')"></script>`;
const PAGE = `<!doctype html><meta charset="utf-8"><title>m</title><script>window.log = []</script>
<script>window.wall = 'adblock-wall'</script>
<b>wall</b> caf\u00e9
${script('app.js')}${script('latin1.js')}${script('free.js')}
${script('ad.js', 'blocked.velum-test.org')}${script('plain.js', 'blocked.velum-test.org')}`;
const JS = { 'content-type': 'text/javascript' };
const answers = {
  '/': [{ 'content-type': 'text/html' }, PAGE],
  '/app.js': [JS, 'window.adsOn = true; window.name1 = "\u0457";'],
  '/latin1.js': [{ 'content-type': 'text/javascript; charset=iso-8859-1' }, Buffer.from('window.latin = "shown \u00e9";', 'latin1')],
  '/free.js': [JS, 'window.free = 1;'],
  '/api': [{ 'content-type': 'application/json' }, '{"adSlots":[1],"text":"adSlots \u0457"}'],
};
const seen = [];
const proxy = http.createServer((req, res) => {
  const { pathname, hostname } = new URL(req.url, 'http://x');
  seen.push(`${hostname}${pathname}`);
  if (hostname === 'list.velum-test.org') return void res.writeHead(200, { 'content-type': 'text/plain' }).end(SUBSCRIPTION);
  const [headers, body] = answers[pathname] ?? [JS, 'window.leaked = true;'];
  res.writeHead(200, { 'cache-control': 'no-store', ...headers }).end(body);
});
await new Promise((r) => proxy.listen(0, '127.0.0.1', r));

const { check, finish } = checks();
let firefox;
try {
  firefox = await launchFirefox({ proxyPort: proxy.address().port, bidiPort: process.env.VELUM_FIREFOX_PORT ?? '9342' });
  const { send, ext, extTab, tab } = firefox;
  const read = async (expression) =>
    JSON.parse((await send('script.evaluate', { expression: `(async () => JSON.stringify(await (${expression}) ?? null))()`, target: { context: tab }, awaitPromise: true })).result.value);
  const open = async () => {
    seen.length = 0;
    await send('browsingContext.navigate', { context: tab, url: `http://${HOST}/`, wait: 'complete' });
    await sleep(500);
  };
  const STATE = '{ adsOn: window.adsOn, latin: window.latin, name: window.name1, body: document.body.innerText.trim(), wall: window.wall, log: window.log, leaked: window.leaked }';

  await open();
  const before = await read(STATE);
  check('without filters nothing changes', before.adsOn === true && before.wall === 'adblock-wall' && before.body.startsWith('wall') && before.leaked === true, JSON.stringify(before));

  await send('browsingContext.navigate', { context: extTab, url: `${EXT_ORIGIN}/dashboard.html#/rules`, wait: 'complete' });
  await ext(`await browser.storage.local.set({ userFilters: { enabled: true, text: ${JSON.stringify(FILTERS)}, subscriptions: [{ id: 'sub1', url: 'http://list.velum-test.org/list.txt', title: 'T', enabled: true, addedAt: 1 }] } });`);
  const compiled = async (id) => JSON.parse((await ext(`return JSON.stringify((await browser.storage.local.get('userFilterData:${id}'))['userFilterData:${id}']?.data ?? null);`)).value);
  let data = null;
  let list = null;
  for (let t = 0; t < 40 && !(data?.modifiers && list); t++) {
    await sleep(250);
    [data, list] = [await compiled('mine'), await compiled('sub1')];
  }
  check('My filters compile them', data?.modifiers?.replace.length === 4 && data.modifiers.redirects.length === 2 && data.problemCount === 0, JSON.stringify(data?.problems));
  check('a subscribed list may not edit responses', list?.problemCount === 1 && !list.modifiers && list.problems[0].text?.key === 'lint_scriptlet_trusted', JSON.stringify(list?.problems));
  await sleep(1200);

  await open();
  const after = await read(STATE);
  check('$replace edits a script', after.adsOn === false && after.name === '\u0457', JSON.stringify(after));
  check('…in its own encoding', after.latin === 'hidden \u00e9', after.latin);
  check('$replace and an HTML filter share a page', after.body.startsWith('gone caf\u00e9') && after.wall === undefined, after.body);
  const api = await read(`fetch('/api', { method: 'POST' }).then((r) => r.text())`);
  check('$replace edits an answer to fetch', api === '{"no_ads":[1],"text":"adSlots \u0457"}', api);
  check('$redirect-rule answers a blocked script with an empty one', after.log.includes('ad.js loaded') && after.leaked === undefined, after.log.join());
  check('…unless a filter keeps it blocked', after.log.includes('plain.js failed'));
  check('…and leaves requests alone that nothing blocks', after.log.includes('free.js loaded') && seen.includes(`${HOST}/free.js`) && !seen.some((s) => s.startsWith('blocked.')), seen.join());

  const { value: tabId } = await ext(`return (await browser.tabs.query({ url: '*://${HOST}/*' }))[0].id;`);
  await send('browsingContext.navigate', { context: extTab, url: `${EXT_ORIGIN}/dashboard.html#/logger?tab=${tabId}`, wait: 'complete' });
  await sleep(1500);
  const { value: named } = await ext(`const k = 'log:${tabId}'; const { entries } = (await browser.storage.session.get(k))[k];
    return entries.filter((e) => e.url.includes('blocked.')).map((e) => e.url.split('/').pop() + ' ' + e.outcome + ' ' + e.rule?.rulesetId).join();`);
  check('the request log shows the replaced request and names its list', named.startsWith('ad.js redirected user-mine') && !named.includes('undefined'), named);
  await ext(`[...document.querySelectorAll('[role=radio]')].find((b) => b.textContent.includes('On this page')).click();`);
  await sleep(1500);
  const rows = (await ext(`return [...document.querySelectorAll('[data-kind=replace]')].map((r) => r.innerText).join('|');`)).value;
  check('“On this page” shows the edits', rows.includes('adsOn') && rows.includes('Changed'), rows.replace(/\s+/g, ' ').slice(0, 200));

  for (const [name, site] of [['paused', { enabled: false }], ['Relaxed', { enabled: true, profile: 'relaxed' }], ['page scripts off', { enabled: true, scriptlets: false }]]) {
    await ext(`await browser.storage.local.set({ sites: ${JSON.stringify({ [HOST]: site })} });`);
    await sleep(1200);
    await open();
    check(`responses are left alone: ${name}`, (await read(STATE)).adsOn === true);
  }
} catch (err) {
  console.error('ERROR', err);
  check('run', false);
} finally {
  await firefox?.close();
  proxy.close();
}
finish();
