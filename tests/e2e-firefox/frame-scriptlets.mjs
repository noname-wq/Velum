// Filters for the frames inside a site (`example.com>>##+js(…)`) in a real Firefox: from the bundled
// lists and from My filters, in frames on other hosts and in frames without an address.
import http from 'node:http';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { checks, EXT, EXT_ORIGIN, launchFirefox, sleep } from './firefox.mjs';

/** A site whose frames may not open windows, and a host the filter leaves alone, from the lists in the build. */
function findNoWindowOpen() {
  const dir = path.join(EXT, 'scriptlets');
  // Lists that are on by default; a regional one may be off.
  for (const file of ['ads-ubo-filters', 'ads-ubo-quick-fixes', 'trackers-ubo-privacy'].map((id) => `${id}.frames.json`)) {
    if (!existsSync(path.join(dir, file))) continue;
    const table = JSON.parse(readFileSync(path.join(dir, file), 'utf8'));
    const call = table.calls.findIndex((c) => c.length === 1 && c[0] === 'ubo-nowoif');
    const plain = (map, end) => Object.keys(map).find((h) => map[h].includes(call) && end.test(h));
    const site = plain(table.hosts, /^[a-z][a-z0-9-]*\.(?!\*)[a-z]+>>$/);
    const excluded = plain(table.except, /^[a-z][a-z0-9-]*\.(?!\*)[a-z]+$/);
    if (call >= 0 && site && excluded) return { site: site.slice(0, -2), excluded };
  }
  throw new Error(`no \`host>>\` filter against window.open in ${readdirSync(dir).join(' ')}`);
}

const { site, excluded } = findNoWindowOpen();
const PLAYER = 'player.velum-test.org';
const NESTED = 'nested.velum-test.org';
const MINE = 'mine.velum-test.org';
const TOP = (own) => `<!doctype html><title>t</title><iframe src="http://${PLAYER}/frame"></iframe><iframe src="http://${excluded}/frame"></iframe>
<iframe src="http://${own}/frame"></iframe><iframe srcdoc="<p>no address</p>"></iframe>`;
/** Empty frames pointed at a host a few milliseconds later, as ad and player code does; timers are too slow in a background tab. */
const MOVING = `<!doctype html><title>t</title><script>
const start = performance.now(), moves = [];
for (let i = 0; i < 40; i++) {
  const frame = document.createElement('iframe');
  document.documentElement.append(frame);
  moves.push([start + i, () => { frame.src = 'http://' + (i % 2 ? '${excluded}' : '${PLAYER}') + '/frame'; }]);
}
const tick = new MessageChannel();
tick.port1.onmessage = () => {
  while (moves.length && performance.now() >= moves[0][0]) moves.shift()[1]();
  if (moves.length) tick.port2.postMessage(0);
};
tick.port2.postMessage(0);
</script>`;
const proxy = http.createServer((req, res) => {
  const { pathname, hostname } = new URL(req.url, 'http://x');
  const nested = hostname === PLAYER ? `<iframe src="http://${NESTED}/frame"></iframe>` : '';
  res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }).end(pathname === '/frame' ? `<!doctype html><p>frame</p>${nested}` : pathname === '/moving' ? MOVING : TOP(hostname));
});
await new Promise((r) => proxy.listen(0, '127.0.0.1', r));

const { check, finish } = checks();
let firefox;
try {
  firefox = await launchFirefox({ proxyPort: proxy.address().port, bidiPort: process.env.VELUM_FIREFOX_PORT ?? '9343' });
  const { send, ext, extTab, tab } = firefox;
  const guarded = async (context) =>
    (await send('script.evaluate', { expression: `!Function.prototype.toString.call(window.open).includes('[native code]')`, target: { context }, awaitPromise: false })).result.value;
  const nameOf = (url) => ({ [PLAYER]: 'player', [NESTED]: 'nested', [excluded]: 'excluded' })[URL.parse(url)?.hostname] ?? (url === 'about:srcdoc' ? 'srcdoc' : 'own');
  /** Whether a scriptlet replaced `window.open`, for each frame of a page on `host`. */
  const open = async (host) => {
    await send('browsingContext.navigate', { context: tab, url: `http://${host}/`, wait: 'complete' });
    await sleep(700);
    const [page] = (await send('browsingContext.getTree', { root: tab })).contexts;
    const out = { page: await guarded(tab) };
    const visit = async (frames) => {
      for (const f of frames ?? []) {
        out[nameOf(f.url)] = await guarded(f.context);
        await visit(f.children);
      }
    };
    await visit(page.children);
    return out;
  };
  const same = (got, want) => Object.keys(want).every((k) => got[k] === want[k]) && Object.keys(got).length === Object.keys(want).length;
  const expectState = async (name, host, want) => {
    const got = await open(host);
    check(name, same(got, want), JSON.stringify(got));
  };
  const setSites = async (sites) => {
    await ext(`await browser.storage.local.set({ sites: ${JSON.stringify(sites)} });`);
    await sleep(800);
  };

  const on = { page: false, player: true, nested: true, excluded: false, own: true, srcdoc: true };
  const off = { page: false, player: false, nested: false, excluded: false, own: false, srcdoc: false };
  await expectState(`a list's filter runs in the frames of ${site}, not in the page or on ${excluded}`, site, on);

  await send('browsingContext.navigate', { context: tab, url: `http://${site}/moving`, wait: 'complete' });
  await sleep(2000);
  const moved = { player: [], excluded: [], other: [] };
  for (const f of (await send('browsingContext.getTree', { root: tab })).contexts[0].children) (moved[nameOf(f.url)] ?? moved.other).push(await guarded(f.context));
  check(
    'frames that were empty at first go by where they went',
    moved.player.length === 20 && moved.player.every(Boolean) && moved.excluded.length === 20 && !moved.excluded.some(Boolean),
    JSON.stringify(Object.fromEntries(Object.entries(moved).map(([k, v]) => [k, `${v.filter(Boolean).length} of ${v.length}`]))),
  );
  await open(site);

  const { value: tabId } = await ext(`return (await browser.tabs.query({ url: '*://${site}/*' }))[0].id;`);
  await send('browsingContext.navigate', { context: extTab, url: `${EXT_ORIGIN}/dashboard.html#/logger?tab=${tabId}`, wait: 'complete' });
  await sleep(1200);
  await ext(`[...document.querySelectorAll('[role=radio]')].find((b) => b.textContent.includes('On this page')).click();`);
  await sleep(1200);
  const { value: hosts } = await ext(`const row = document.querySelector('section[aria-label=Scriptlets] [title="${site}>>##+js(ubo-nowoif)"]')?.parentElement;
    return row ? [...row.querySelectorAll('[title]')].at(-1).title : '';`);
  check('“On this page” names the filter and its frames', hosts.includes(PLAYER) && hosts.includes(NESTED) && !hosts.includes(excluded), hosts);

  await expectState('the same frames on another site are left alone', 'other.velum-test.org', off);
  for (const [name, settings] of [['paused', { enabled: false }], ['Relaxed', { enabled: true, profile: 'relaxed' }], ['scriptlets off', { enabled: true, scriptlets: false }]]) {
    await setSites({ [site]: settings });
    await expectState(`no frame is changed: site ${name}`, site, off);
  }
  await setSites({ [PLAYER]: { enabled: false } });
  await expectState('a frame whose own host is paused is left alone', site, { ...on, player: false });
  await setSites({});

  const text = `${MINE}>>,~${NESTED}##+js(nowoif)\n${MINE}>>##.promo`;
  await send('browsingContext.navigate', { context: extTab, url: `${EXT_ORIGIN}/dashboard.html#/rules`, wait: 'complete' });
  await ext(`await browser.storage.local.set({ userFilters: { enabled: true, text: ${JSON.stringify(text)}, subscriptions: [] } });`);
  let data = null;
  for (let t = 0; t < 40 && !data; t++) {
    await sleep(250);
    data = JSON.parse((await ext(`return JSON.stringify((await browser.storage.local.get('userFilterData:mine'))['userFilterData:mine']?.data ?? null);`)).value);
  }
  check('My filters compile them and explain the one for hiding', data?.problemCount === 1 && data.problems[0].text?.key === 'lint_frames_scriptlets_only', JSON.stringify(data?.problems));
  await sleep(800);
  await expectState('My filters run in the frames of the site', MINE, { ...on, nested: false, excluded: true });
} catch (err) {
  console.error('ERROR', err);
  check('run', false);
} finally {
  await firefox?.close();
  proxy.close();
}
finish();
