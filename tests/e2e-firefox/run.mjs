// End-to-end check of the Firefox build (blocking webRequest engine) in a real
// Firefox, driven through WebDriver BiDi: Playwright's Firefox cannot load
// extensions. Run `npm run build:firefox` first, then `npm run test:e2e:firefox`.
//
// A local HTTP proxy stands in for every host, so the test sees exactly which
// requests left the browser. The DevTools panel is opened in the real toolbox
// from the browser chrome (system access). Environment: FIREFOX (binary, default `firefox`),
// VELUM_FIREFOX_PORT (BiDi port, default 9339), CI (set by CI hosts: a check that cannot
// run is a failure, not a skip).
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const EXT = path.resolve(process.argv[2] ?? '.output/firefox-mv2');
if (!existsSync(path.join(EXT, 'manifest.json'))) {
  console.error(`No Firefox build at ${EXT}: run \`npm run build:firefox\` first.`);
  process.exit(1);
}
const THREAT_HOST = JSON.parse(readFileSync(path.join(EXT, 'threats/security-urlhaus.json'), 'utf8'))[0];
const UUID = '6f0f9d39-0d3b-4c39-9f5e-5d3d2f1c9a11';
const EXT_ORIGIN = `moz-extension://${UUID}`;
// A list exception for a script, which must not count as a block.
const EXCEPTION = JSON.parse(readFileSync(path.join(EXT, 'rulesets/ads-easylist.json'), 'utf8'))
  .filter((r) => r.action.type === 'allow' && Object.keys(r.condition).every((k) => k === 'urlFilter' || k === 'resourceTypes') && (r.condition.resourceTypes ?? ['script']).includes('script'))
  .map((r) => /^\|\|([a-z0-9.-]+\.[a-z]+)(\/[\w./-]*)?\^?$/.exec(r.condition.urlFilter ?? ''))
  .find(Boolean);
const EXCEPTED = `http://${EXCEPTION[1]}${EXCEPTION[2] ?? '/x.js'}`;
// A host whose tabs EasyList closes wherever they come from (`||host^$popup`), and that no list blocks as a page
// (`$document,popup`): where Velum lets the tab be, it must load.
const PAGE_BLOCKS = new Set(readdirSync(path.join(EXT, 'rulesets')).flatMap((f) => JSON.parse(readFileSync(path.join(EXT, 'rulesets', f), 'utf8')))
  .filter((r) => r.condition.resourceTypes?.includes('main_frame')).flatMap((r) => r.condition.requestDomains ?? []));
const POPUP_HOST = JSON.parse(readFileSync(path.join(EXT, 'popups/ads-easylist.json'), 'utf8'))
  .filter(({ rule }) => rule.action.type === 'block' && Object.keys(rule.condition).sort().join() === 'requestDomains,resourceTypes')
  .flatMap(({ rule }) => rule.condition.requestDomains).find((h) => !PAGE_BLOCKS.has(h));
const seen = [];
// The list served at list.velum-test.org.
let listBody = '||fromlist.velum-test.org^\n';
const PAGE = `<!doctype html><title>t</title>
<script src="http://000491b06a.com/ad.js"></script>
<script src="http://pcoptimizedsettings.com/wp-content/plugins/koko-analytics/a.js"></script>
<script src="http://cdn.velum-test.org/app.js"></script>
<img src="http://cdn.velum-test.org/pic.png">
<iframe src="http://frame.velum-test.org/f.html"></iframe>
<script src="http://www.velum-pop.com/a.css" onload="document.title += ' a:loaded'" onerror="document.title += ' a:blocked'"></script>
<script src="http://www.velum-pop.com/b.css" onload="document.title += ' b:loaded'" onerror="document.title += ' b:blocked'"></script>`;
// A OneTrust-style banner, answered by cookie auto-reject.
const BANNER = `<!doctype html><title>b</title><div id="onetrust-consent-sdk"><div id="onetrust-banner-sdk" style="position:fixed;bottom:0;padding:24px">We use cookies.
<button id="onetrust-accept-btn-handler">Accept all</button><button id="onetrust-reject-all-handler" onclick="document.getElementById('onetrust-banner-sdk').remove()">Reject all</button></div></div>`;
// Cloudflare's check, exempt from the levels, beside a frame that is not.
const CHECK_URLS = ['http://challenges.cloudflare.com/turnstile/v0/api.js', 'http://challenges.cloudflare.com/cdn-cgi/challenge-platform/x'];
const CHECK = `<!doctype html><title>k</title><script src="${CHECK_URLS[0]}"></script><iframe src="${CHECK_URLS[1]}"></iframe><iframe src="http://frame.velum-test.org/f.html"></iframe>`;
// Every way a page opens a tab; each button and link is clicked for real.
const POPUP_AD = `http://${POPUP_HOST}/land`;
const OPENER = `<!doctype html><title>o</title><style>button, a { display: block; height: 30px; width: 200px; margin: 4px }</style>
<button id="ad" onclick="window.open('${POPUP_AD}')">ad</button>
<button id="blank" onclick="const w = window.open('about:blank'); setTimeout(() => { w.location = '${POPUP_AD}'; }, 300)">blank, then ad</button>
<button id="redirect" onclick="window.open('http://hop.velum-test.org/redirect')">redirect to ad</button>
<button id="script" onclick="window.open('http://hop.velum-test.org/script.html')">page that goes to an ad</button>
<button id="inline" onclick="window.open('http://hop.velum-test.org/inline.html')">page that goes to an ad while loading</button>
<button id="fine" onclick="window.open('http://fine.velum-test.org/')">ordinary tab</button>
<button id="listed" onclick="window.open('http://popped.velum-test.org/')">on the subscribed list</button>
<a id="link" href="${POPUP_AD}" target="_blank">link to the ad</a>
<a id="other" href="http://fine.velum-test.org/" target="_blank" onclick="window.open('${POPUP_AD}')">link that also opens an ad</a>`;
const FRAME = `<!doctype html><script src="http://000491b06a.com/in-frame.js"></script>`;

// Runs in the browser chrome: the toolbox, and the Velum panel's text read through
// accessibility (the panel lives in the extension process).
const PANEL_HELPERS = `
  const devtools = () => ChromeUtils.importESModule('resource://devtools/shared/loader/Loader.sys.mjs').require('devtools/client/framework/devtools');
  const gBrowser = () => Services.wm.getMostRecentWindow('navigator:browser').gBrowser;
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const panelRoot = () => {
    const toolbox = devtools().gDevTools.getToolboxes()[0];
    const frame = toolbox?.doc.querySelector('[id^="toolbox-panel-iframe-webext-devtools-panel"]');
    const browser = frame?.contentDocument?.querySelector('browser');
    return browser ? Cc['@mozilla.org/accessibilityService;1'].getService(Ci.nsIAccessibilityService).getAccessibleFor(browser) : null;
  };
  const leaves = (acc, out = []) => {
    if (!acc) return out;
    if (acc.childCount === 0 && acc.name) out.push(acc.name);
    for (let i = 0; i < acc.childCount; i++) leaves(acc.getChildAt(i), out);
    return out;
  };
  const panelText = async (ms, want, done = () => true) => {
    let text = [];
    for (let t = 0; t < ms; t += 250) {
      text = leaves(panelRoot());
      if (text.some((x) => x.includes(want)) && done(text)) break;
      await pause(250);
    }
    return text;
  };
  const press = (name) => {
    const find = (acc) => {
      if (!acc) return null;
      if (acc.name === name && acc.actionCount > 0) return acc;
      for (let i = 0; i < acc.childCount; i++) { const f = find(acc.getChildAt(i)); if (f) return f; }
      return null;
    };
    find(panelRoot())?.doAction(0);
  };
`;

// CNAME uncloaking: these hosts bypass the proxy (DNS lookups behind a proxy are
// never made) and resolve to the local server through Firefox's DNS override,
// with the canonical names set there.
const DIRECT = {
  'metrics.velum-test.org': 'metrics.google-analytics.com', // cloaked tracker (EasyPrivacy, third-party script)
  'edge.velum-test.org': 'cdn.velum-test.org', // a site's own alias
  'assets.velum-test.org': 'assets.velum-cdn.net', // another site, on no list
};
const cnamePage = (port) => `<!doctype html><title>c</title>
${Object.keys(DIRECT).map((h) => `<script src="http://${h}:${port}/c.js"></script>`).join('\n')}
<script src="http://proxied.velum-test.org/c.js"></script>`;

const proxy = http.createServer((req, res) => {
  // Requests that bypass the proxy carry a path; rebuild their address from the Host header.
  seen.push({ url: req.url.startsWith('/') ? `http://${req.headers.host}${req.url}` : req.url, gpc: req.headers['sec-gpc'] });
  const u = new URL(req.url, 'http://x');
  if (u.hostname === 'test.velum' && u.pathname === '/cname.html') return res.writeHead(200, { 'content-type': 'text/html' }).end(cnamePage(port));
  if (u.hostname === 'test.velum' && u.pathname === '/check.html') return res.writeHead(200, { 'content-type': 'text/html' }).end(CHECK);
  if (u.hostname === 'test.velum' && u.pathname === '/banner.html') return res.writeHead(200, { 'content-type': 'text/html' }).end(BANNER);
  // Never finishes in time: pages with it are still loading when they are used.
  if (u.pathname === '/hang.js') return void setTimeout(() => res.writeHead(200, { 'content-type': 'text/javascript' }).end(''), 8000).unref();
  if (u.hostname === 'opener.velum' && u.pathname === '/loading.html') return res.writeHead(200, { 'content-type': 'text/html' }).end(`${OPENER}<script src="/hang.js"></script>`);
  if (u.hostname === 'hop.velum-test.org' && u.pathname === '/inline.html') return res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>h</title><script>location.href = '${POPUP_AD}'</script><script src="/hang.js"></script>`);
  if (u.hostname === 'opener.velum') return res.writeHead(200, { 'content-type': 'text/html' }).end(OPENER);
  if (u.hostname === 'hop.velum-test.org' && u.pathname === '/redirect') return res.writeHead(302, { location: POPUP_AD }).end();
  if (u.hostname === 'hop.velum-test.org') return res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>h</title><script>setTimeout(() => { location.href = '${POPUP_AD}'; }, 500)</script>`);
  if (u.hostname === 'test.velum' || u.hostname === 'managed.velum') return res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
  if (u.hostname === 'list.velum-test.org') return res.writeHead(200, { 'content-type': 'text/plain' }).end(listBody);
  // A page of scripts from the given addresses, on any host.
  if (u.pathname === '/scripts.html') return res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>s</title>${u.searchParams.getAll('src').map((x) => `<script src="${x}"></script>`).join('')}`);
  if (u.hostname === 'frame.velum-test.org') return res.writeHead(200, { 'content-type': 'text/html' }).end(FRAME);
  const type = u.pathname.endsWith('.js') || u.hostname === 'www.velum-pop.com' ? 'text/javascript' : u.pathname.endsWith('.png') ? 'image/png' : 'text/plain';
  // A uBlock filter blocks these scripts by a response header (`$header=popads-node`).
  const extra = u.pathname === '/a.css' ? { 'popads-node': '1' } : {};
  res.writeHead(200, { 'content-type': type, ...extra }).end('');
});
await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
const port = proxy.address().port;

const profile = mkdtempSync(path.join(tmpdir(), 'velum-ff-'));
// Managed configuration: an enterprise policy for Velum (`3rdparty.Extensions`). Release
// builds read policies only from system places (`/etc/firefox/policies/policies.json` on
// Linux), so Firefox runs in its own user and mount namespace with an overlay on `/etc`
// that holds the test's file. Where unprivileged namespaces are not allowed, the policy
// checks are skipped, except in CI, where that fails the run. The policy touches only its
// own site, so the other checks run as without one.
const POLICY = { sites: { 'managed.velum': { enabled: false } }, allowSync: false, lists: { 'no-such-list': true } };
const etc = mkdtempSync(path.join(tmpdir(), 'velum-ff-etc-'));
mkdirSync(path.join(etc, 'upper/firefox/policies'), { recursive: true });
mkdirSync(path.join(etc, 'work'));
writeFileSync(path.join(etc, 'upper/firefox/policies/policies.json'), JSON.stringify({ policies: { '3rdparty': { Extensions: { 'velum@velum.dev': POLICY } } } }));
let namespaces = true;
try {
  execFileSync('unshare', ['--user', '--map-root-user', '--mount', 'true'], { stdio: 'ignore' });
} catch {
  namespaces = false;
}
const prefs = {
  'network.proxy.type': 1,
  'network.proxy.http': '127.0.0.1',
  'network.proxy.http_port': port,
  'network.proxy.no_proxies_on': Object.keys(DIRECT).join(', '),
  'network.proxy.allow_hijacking_localhost': true,
  // Preloaded hosts (`challenges.cloudflare.com`) stay on http, so the proxy answers for them too.
  'network.stricttransportsecurity.preloadlist': false,
  'extensions.webextensions.uuids': JSON.stringify({ 'velum@velum.dev': UUID }),
  'browser.shell.checkDefaultBrowser': false,
  'datareporting.policy.dataSubmissionEnabled': false,
  'toolkit.telemetry.reportingpolicy.firstRun': false,
  'browser.startup.homepage_override.mstone': 'ignore',
  'network.captive-portal-service.enabled': false,
  'network.connectivity-service.enabled': false,
  'extensions.autoDisableScopes': 0,
  // The proxy speaks plain HTTP only: do not try tabs that pages open over HTTPS first.
  'dom.security.https_first': false,
};
writeFileSync(path.join(profile, 'user.js'), Object.entries(prefs).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n'));

const ffArgs = [process.env.FIREFOX ?? 'firefox', '--headless', '--no-remote', '--profile', profile, '--remote-debugging-port', process.env.VELUM_FIREFOX_PORT ?? '9339'];
const MOUNT = 'mount -t overlay overlay -o "lowerdir=/etc,upperdir=$1,workdir=$2" /etc || exit 1; shift 2; exec "$@"';
const ff = namespaces
  ? spawn('unshare', ['--user', '--map-root-user', '--mount', '--', '/bin/sh', '-c', MOUNT, 'sh', path.join(etc, 'upper'), path.join(etc, 'work'), ...ffArgs], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } })
  : spawn(ffArgs[0], ffArgs.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } });
let wsUrl;
await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('Firefox did not start')), 30000);
  ff.on('error', (err) => { clearTimeout(t); reject(err); });
  ff.stderr.on('data', (d) => {
    const m = /WebDriver BiDi listening on (ws:\/\/\S+)/.exec(String(d));
    if (m) { wsUrl = m[1]; clearTimeout(t); resolve(); }
  });
});

const ws = new WebSocket(`${wsUrl}/session`);
await new Promise((r) => ws.addEventListener('open', r));
let nextId = 1;
const waiting = new Map();
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && waiting.has(msg.id)) {
    waiting.get(msg.id)(msg);
    waiting.delete(msg.id);
  }
});
const send = (method, params) => new Promise((resolve, reject) => {
  const id = nextId++;
  waiting.set(id, (m) => (m.type === 'error' ? reject(new Error(`${method}: ${m.error} ${m.message}`)) : resolve(m.result)));
  ws.send(JSON.stringify({ id, method, params }));
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };

try {
  await send('session.new', { capabilities: {} });
  await send('webExtension.install', { extensionData: { type: 'path', path: EXT } });
  await sleep(4000); // first-run sync
  const { contexts } = await send('browsingContext.getTree', {});
  // onInstalled opened the welcome page (an extension page we can script); the first tab is ours.
  const extTab = contexts.find((c) => c.url.startsWith(EXT_ORIGIN))?.context;
  if (!extTab) throw new Error(`no extension tab: ${contexts.map((c) => c.url)}`);
  const tab = contexts.find((c) => c.context !== extTab).context;
  const ext = async (expr) => (await send('script.evaluate', { expression: `(async () => { ${expr} })()`, target: { context: extTab }, awaitPromise: true })).result;

  const load = async (url) => {
    seen.length = 0;
    await send('browsingContext.navigate', { context: tab, url, wait: 'complete' });
    await sleep(1500);
    return seen.map((s) => s.url);
  };

  // Managed configuration: the policy reaches Velum, applies, and is shown locked.
  let urls;
  const noNamespaces = 'unprivileged user namespaces are not available';
  if (!namespaces && process.env.CI) check('policy checks can run', false, noNamespaces);
  else if (!namespaces) console.log(`SKIP policy checks — ${noNamespaces}`);
  else {
    const managed = await ext(`try { return JSON.stringify(await browser.storage.managed.get()); } catch (e) { return String(e); }`);
    check('policy reaches storage.managed', managed.value === JSON.stringify(POLICY), managed.value);
    urls = await load('http://managed.velum/page.html');
    check('policy: a managed pause lets everything through', urls.some((u) => u.includes('000491b06a.com/ad.js')));
    await send('browsingContext.navigate', { context: extTab, url: `${EXT_ORIGIN}/dashboard.html#/settings`, wait: 'complete' });
    await sleep(1500);
    const settingsText = (await ext(`return document.body.innerText;`)).value;
    check('policy: Settings names it and lists ignored entries', settingsText.includes('Managed by your organisation') && settingsText.includes('lists.no-such-list'));
    check('policy: sync is locked off', settingsText.includes('Sync is turned off by your organisation.'));
    const stored = await ext(`return JSON.stringify((await browser.storage.local.get('sites')).sites ?? {});`);
    check('policy: the user\'s stored sites are untouched', !stored.value.includes('managed.velum'), stored.value);
  }

  urls = await load('http://test.velum/page.html?utm_source=news&id=3');
  check('clean links removed utm_source from the page address', urls.includes('http://test.velum/page.html?id=3'), urls[0]);
  check('list block rule stops the ad script', !urls.some((u) => u.includes('000491b06a.com/ad.js')));
  check('block rule applies inside a frame', !urls.some((u) => u.includes('in-frame.js')) && urls.some((u) => u.includes('frame.velum-test.org')));
  check('$redirect rule never reaches the network', !urls.some((u) => u.includes('koko-analytics')));
  check('allowed requests go through', urls.includes('http://cdn.velum-test.org/app.js') && urls.includes('http://cdn.velum-test.org/pic.png'));
  check('Sec-GPC header is sent', seen.length > 0 && seen.every((s) => s.gpc === '1'));
  const title = (await send('script.evaluate', { expression: 'document.title', target: { context: tab }, awaitPromise: false })).result.value;
  check('response-header rule blocks only the response that carries the header', title.includes('a:blocked') && title.includes('b:loaded'), title);

  const tabId = await ext(`const [t] = await browser.tabs.query({ url: 'http://test.velum/*' }); return t.id;`);
  const counts = await ext(`return JSON.stringify(await browser.runtime.sendMessage({ type: 'page:counts', tabId: ${tabId.value} }));`);
  const total = JSON.parse(counts.value)?.total;
  check('popup counter (page:counts) reports blocks', total >= 2, `total=${total}`);
  await sleep(1000);
  const log = await ext(`const k = 'log:${tabId.value}'; return JSON.stringify((await browser.storage.session.get(k))[k]);`);
  const entries = JSON.parse(log.value).entries;
  const adEntry = entries.find((e) => e.url.includes('000491b06a.com/ad.js'));
  check('request log marks the block and names the list', adEntry?.outcome === 'blocked' && adEntry?.rule?.rulesetId === 'ads-easylist', JSON.stringify(adEntry?.rule ?? adEntry?.outcome));
  const red = entries.find((e) => e.url.includes('koko-analytics'));
  check('request log marks the redirect', red?.outcome === 'redirected', red?.outcome);
  const engine = await ext(`return JSON.stringify((await browser.storage.local.get('engine')).engine);`);
  const eng = JSON.parse(engine.value);
  check('engine status: rulesets enabled, no budget', eng.enabled.length >= 8 && eng.unlimited === true && !eng.error, `${eng.enabled.length} rulesets, error=${eng.error}`);

  // DevTools panel: Firefox gives DevTools pages only content-script APIs, so the
  // panel reads the log through the background. The real toolbox is opened from
  // the browser chrome (system access) and the panel read through accessibility.
  const { contexts: chromeWindows } = await send('browsingContext.getTree', { 'moz:scope': 'chrome' });
  const chromeCtx = chromeWindows[0].context;
  const chrome = async (body) => {
    const r = await send('script.evaluate', { expression: `(async () => { ${PANEL_HELPERS} ${body} })()`, target: { context: chromeCtx }, awaitPromise: true });
    if (r.type === 'exception') throw new Error(r.exceptionDetails.text);
    return JSON.parse(r.result.value);
  };
  const opened = await chrome(`
    const { gDevTools } = devtools();
    const tab = gBrowser().tabs.find((t) => t.linkedBrowser.currentURI.spec.startsWith('http://test.velum/'));
    const toolbox = await gDevTools.showToolboxForTab(tab, { toolId: 'webconsole' });
    await pause(1000);
    const id = toolbox.doc.querySelector('[id^="toolbox-tab-webext-devtools-panel"]')?.id.slice('toolbox-tab-'.length);
    if (!id) return JSON.stringify({ id: null });
    await toolbox.selectTool(id);
    return JSON.stringify({ id, text: await panelText(5000, 'EasyList') });
  `);
  check('DevTools panel is in the Firefox toolbox', !!opened.id, opened.id ?? 'no Velum tab');
  const shown = opened.text ?? [];
  check('DevTools panel shows the inspected tab\'s log with list names', shown.includes('/ad.js') && shown.includes('EasyList'), shown.slice(0, 12).join(' | '));
  await send('browsingContext.navigate', { context: tab, url: 'http://test.velum/live.html', wait: 'complete' });
  const live = await chrome(`return JSON.stringify(await panelText(5000, '/live.html'));`);
  check('DevTools panel updates live (log:watch port)', live.includes('/live.html'));
  const page = await chrome(`press('On this page'); return JSON.stringify(await panelText(8000, 'rules checked in 2 frames'));`);
  const summary = page.find((t) => t.includes('rules checked')) ?? '';
  check('DevTools panel scans the page (log:activity)', /[1-9][\d,]* rules checked in 2 frames/.test(summary), summary);
  await send('browsingContext.navigate', { context: tab, url: 'http://test.velum/banner.html', wait: 'complete' });
  const banner = await chrome(`return JSON.stringify(await panelText(15000, 'OneTrust', (text) => text.includes('Rejected')));`);
  check('DevTools panel shows a rejected cookie banner, live (log:consent)', banner.includes('OneTrust') && banner.includes('Rejected'), banner.slice(-12).join(' | '));
  check('DevTools panel does not offer to change the site', !banner.some((x) => x.includes('Stop rejecting')));
  await chrome(`press('Open in dashboard'); return 'null';`);
  await sleep(1500);
  const { contexts: afterOpen } = await send('browsingContext.getTree', {});
  check('“Open in dashboard” opens the log of the tab (log:dashboard)', afterOpen.some((c) => c.url.startsWith(`${EXT_ORIGIN}/dashboard.html#/logger?tab=${tabId.value}`)), afterOpen.map((c) => c.url).join(', '));
  const refused = await ext(`return String(await new Promise((r) => browser.tabs.executeScript(${tabId.value}, { code: 'browser.runtime.sendMessage({ type: "log:read", tabId: ${tabId.value} }).then((x) => x === undefined ? "refused" : "answered", () => "refused")' }).then(([x]) => r(x), (e) => r('err ' + e))));`);
  check('log:* messages from content scripts are refused', refused.value === 'refused', refused.value);

  // Pause the site: everything goes through, GPC header included.
  await ext(`const s = (await browser.storage.local.get('sites')).sites ?? {}; s['test.velum'] = { ...(s['test.velum'] ?? {}), enabled: false }; await browser.storage.local.set({ sites: s });`);
  await sleep(1500);
  urls = await load('http://test.velum/page.html?utm_source=news');
  check('paused site: list rules do not apply', urls.some((u) => u.includes('000491b06a.com/ad.js')));
  check('paused site: frames inherit the pause', urls.some((u) => u.includes('in-frame.js')));
  check('paused site: clean links leave the address alone', urls.includes('http://test.velum/page.html?utm_source=news'));
  check('paused site: no GPC header on the page', seen.find((s) => s.url.startsWith('http://test.velum/'))?.gpc === undefined);

  // Lockdown on the site: third-party scripts blocked above list exceptions.
  await ext(`const s = (await browser.storage.local.get('sites')).sites; s['test.velum'] = { enabled: true, profile: 'lockdown' }; await browser.storage.local.set({ sites: s });`);
  await sleep(1500);
  urls = await load('http://test.velum/page.html');
  check('Lockdown blocks third-party scripts', !urls.includes('http://cdn.velum-test.org/app.js') && urls.includes('http://cdn.velum-test.org/pic.png'));
  urls = await load('http://test.velum/check.html');
  check('Lockdown lets Cloudflare’s check through, not other frames', CHECK_URLS.every((x) => urls.includes(x)) && !urls.some((x) => x.includes('frame.velum-test.org')), urls.join(', '));
  // Lists off: the engine follows ruleset changes.
  await ext(`const s = (await browser.storage.local.get('sites')).sites; delete s['test.velum']; await browser.storage.local.set({ sites: s, lists: { easylist: false } });`);
  await sleep(2000);
  urls = await load('http://test.velum/page.html');
  check('turning EasyList off lifts its rules', urls.some((u) => u.includes('000491b06a.com/ad.js')));
  const eng2 = JSON.parse((await ext(`return JSON.stringify((await browser.storage.local.get('engine')).engine);`)).value);
  check('engine status follows the list switch', !eng2.enabled.includes('ads-easylist'));

  await ext(`await browser.storage.local.set({ lists: {} });`);
  await sleep(2000);

  // Counters: blocks and replacements only, all of the page's, and the last page of a closed tab.
  const AD = 'http://000491b06a.com/ad.js';
  const scripts = (host, ...src) => `http://${host}/scripts.html?${src.map((x) => `src=${encodeURIComponent(x)}`).join('&')}`;
  const pageCounts = async (id) => JSON.parse((await ext(`return JSON.stringify(await browser.runtime.sendMessage({ type: 'page:counts', tabId: ${id} }));`)).value).total;
  const logged = async (id) => JSON.parse((await ext(`const k = 'log:${id}'; return JSON.stringify((await browser.storage.session.get(k))[k] ?? { entries: [] });`)).value).entries;
  const lifetime = async () => (await ext(`return (await browser.storage.local.get('stats')).stats?.lifetimeBlocked ?? 0;`)).value;
  urls = await load(scripts('count.velum', AD, EXCEPTED));
  await sleep(700);
  const excepted = (await logged(tabId.value)).find((e) => e.url === EXCEPTED);
  check('an exception from a list is logged', urls.includes(EXCEPTED) && excepted?.outcome === 'allowed' && !!excepted.rule, `${EXCEPTED} ${JSON.stringify(excepted?.rule)}`);
  // Firefox may ask for a blocked script twice (speculatively, then for the page): the log says how often.
  const blocksOf = async (id) => (await logged(id)).filter((e) => e.outcome === 'blocked' || e.outcome === 'redirected').length;
  const only = [await pageCounts(tabId.value), await blocksOf(tabId.value)];
  check('the popup counter leaves exceptions out', only[0] > 0 && only[0] === only[1], only.join(' of '));
  const short = [];
  for (let i = 0; i < 6; i++) {
    await load('http://test.velum/page.html');
    const inLog = await blocksOf(tabId.value);
    const counted = await pageCounts(tabId.value);
    if (counted !== inLog) short.push(`${counted} of ${inLog}`);
  }
  check('the popup counter has every block of the page', !short.length, short.join(', '));
  await load('about:blank');
  const before = await lifetime();
  const other = (await ext(`return (await browser.tabs.create({ url: ${JSON.stringify(scripts('close.velum', AD))}, active: false })).id;`)).value;
  await sleep(2000);
  const blocks = await blocksOf(other);
  await ext(`await browser.tabs.remove(${other});`);
  await sleep(1500);
  check('lifetime statistics include the last page of a closed tab', blocks > 0 && (await lifetime()) === before + blocks, `${before} + ${blocks} → ${await lifetime()}`);

  // Sites under shared suffixes are different sites (Public Suffix List): Lockdown blocks third-party scripts.
  await ext(`await browser.storage.local.set({ sites: { 'news.kyiv.ua': { enabled: true, profile: 'lockdown' }, 'alice.github.io': { enabled: true, profile: 'lockdown' } } });`);
  await sleep(1500);
  urls = await load(scripts('news.kyiv.ua', 'http://shop.kyiv.ua/a.js', 'http://cdn.news.kyiv.ua/b.js'));
  check('kyiv.ua: another site is third-party, a subdomain is not', !urls.includes('http://shop.kyiv.ua/a.js') && urls.includes('http://cdn.news.kyiv.ua/b.js'));
  urls = await load(scripts('alice.github.io', 'http://bob.github.io/a.js', 'http://alice.github.io/b.js'));
  check('github.io: another user\'s page is third-party', !urls.includes('http://bob.github.io/a.js') && urls.includes('http://alice.github.io/b.js'));

  // Temporary pauses: over on time, or with their tab, and never among the stored sites.
  await ext(`await browser.storage.local.set({ sites: {} });`);
  const pause = (p) => ext(`await browser.storage.session.set({ pauses: { 'pause.velum': ${JSON.stringify(p)} } });`);
  const pauses = async () => (await ext(`return JSON.stringify((await browser.storage.session.get('pauses')).pauses ?? {});`)).value;
  const adLoads = async () => (await load(scripts('pause.velum', AD))).includes(AD);
  check('temporary pause: the site is protected before it', !(await adLoads()));
  await pause({ kind: '10min', until: Date.now() + 9000 });
  await sleep(1500);
  check('temporary pause: everything goes through', await adLoads());
  await sleep(9000);
  check('temporary pause: it ends by itself', !(await adLoads()) && (await pauses()) === '{}', await pauses());
  const owner = (await ext(`return (await browser.tabs.create({ url: 'http://pause.velum/', active: false })).id;`)).value;
  await pause({ kind: 'tab', tab: owner });
  await sleep(1500);
  check('pause until a tab closes: everything goes through', await adLoads());
  await ext(`await browser.tabs.remove(${owner});`);
  await sleep(1500);
  check('pause until a tab closes: it ends with the tab', !(await adLoads()) && (await pauses()) === '{}', await pauses());
  const kept = (await ext(`return JSON.stringify((await browser.storage.local.get('sites')).sites);`)).value;
  check('temporary pauses are not written to the sites', kept === '{}', kept);

  // Import from uBlock Origin: the file is read, previewed and added; the background downloads the list.
  const ubo = JSON.stringify({
    userSettings: { importedLists: ['http://list.velum-test.org/ubo.txt'] },
    selectedFilterLists: ['user-filters', 'easylist', 'http://list.velum-test.org/ubo.txt'],
    whitelist: ['moz-extension-scheme', 'trusted.velum'],
    userFilters: '||imported.velum-test.org^',
  });
  await send('browsingContext.navigate', { context: extTab, url: `${EXT_ORIGIN}/dashboard.html#/settings?section=backup`, wait: 'complete' });
  await sleep(1500);
  // WebDriver cannot pick files on extension pages: hand the input one from the page.
  await ext(`
    const input = document.querySelector('input[aria-label="File from uBlock Origin"]');
    const files = new DataTransfer();
    files.items.add(new File([${JSON.stringify(ubo)}], 'my-ublock-backup.txt', { type: 'text/plain' }));
    input.files = files.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  `);
  await sleep(1000);
  await ext(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Add to Velum').click();`);
  await sleep(3000);
  const imported = JSON.parse((await ext(`const s = await browser.storage.local.get(null); const sub = s.userFilters.subscriptions[0]; return JSON.stringify({ sites: s.sites, text: s.userFilters.text, url: sub?.url, filters: s['userFilterData:' + sub?.id]?.data?.filters });`)).value);
  check('uBlock Origin import: filters, subscription and trusted site are added', imported.sites['trusted.velum']?.enabled === false && imported.text.includes('||imported.velum-test.org^') && imported.filters === 1, JSON.stringify(imported));
  urls = await load(scripts('lists.velum', 'http://imported.velum-test.org/a.js', 'http://fromlist.velum-test.org/a.js', 'http://cdn.velum-test.org/app.js'));
  check('uBlock Origin import: the filters and the list apply', urls.includes('http://cdn.velum-test.org/app.js') && !urls.some((u) => /\/\/(imported|fromlist)\./.test(u)), urls.join(', '));

  // Subscriptions: a list last downloaded two days ago is refreshed by the background, in a hidden frame.
  const refresh = async () => {
    await ext(`
      const { userFilters } = await browser.storage.local.get('userFilters');
      const key = 'userFilterData:' + userFilters.subscriptions[0].id;
      const stored = (await browser.storage.local.get(key))[key];
      await browser.storage.local.set({ [key]: { ...stored, checkedAt: Date.now() - 2 * 86_400_000 } });
      await browser.alarms.create('velum-user-filters', { when: Date.now() });
    `);
    await sleep(3000);
    return JSON.parse((await ext(`
      const { userFilters } = await browser.storage.local.get('userFilters');
      const key = 'userFilterData:' + userFilters.subscriptions[0].id;
      const { data, error, checkedAt } = (await browser.storage.local.get(key))[key];
      const page = await browser.runtime.getBackgroundPage();
      return JSON.stringify({ sources: data.network.map((n) => n.source), error, fresh: Date.now() - checkedAt < 60_000, frames: page.document.querySelectorAll('iframe').length });
    `)).value);
  };
  listBody = '||newer.velum-test.org^\n';
  const refreshed = await refresh();
  check('subscriptions: the background refreshes a stale list and closes its page', refreshed.sources.join() === '||newer.velum-test.org^' && refreshed.fresh && !refreshed.error && refreshed.frames === 0, JSON.stringify(refreshed));
  urls = await load(scripts('lists.velum', 'http://fromlist.velum-test.org/a.js', 'http://newer.velum-test.org/a.js'));
  check('subscriptions: the refreshed list applies', urls.includes('http://fromlist.velum-test.org/a.js') && !urls.includes('http://newer.velum-test.org/a.js'));
  listBody = '<!doctype html><title>Gone</title>';
  const failed = await refresh();
  check('subscriptions: a failed download keeps the list', failed.sources.join() === '||newer.velum-test.org^' && failed.fresh && !!failed.error && failed.frames === 0, JSON.stringify(failed));

  // `$popup` filters: tabs that pages open to listed addresses are closed.
  listBody = '||newer.velum-test.org^\n||popped.velum-test.org^$popup\n';
  await refresh();
  const openerId = (await (async () => { await load('http://opener.velum/'); return ext(`return (await browser.tabs.query({ url: 'http://opener.velum/*' }))[0].id;`); })()).value;
  /** Clicks an element of the opener; the addresses of the tabs left open by it (closed again). */
  const opens = async (id, want = [], fresh = true, button = 0) => {
    if (fresh) await load('http://opener.velum/');
    await send('browsingContext.activate', { context: tab });
    const had = new Set((await send('browsingContext.getTree', {})).contexts.map((c) => c.context));
    const box = JSON.parse((await send('script.evaluate', { expression: `(() => { const b = document.getElementById('${id}').getBoundingClientRect(); return JSON.stringify([Math.round(b.x + 20), Math.round(b.y + 10)]); })()`, target: { context: tab }, awaitPromise: false })).result.value);
    await send('input.performActions', { context: tab, actions: [{ type: 'pointer', id: 'mouse', actions: [{ type: 'pointerMove', x: box[0], y: box[1] }, { type: 'pointerDown', button }, { type: 'pointerUp', button }] }] });
    let left;
    // Long enough for the slowest of them to reach the ad, then until the tabs are as wanted.
    for (let t = 0; t < 12; t++) {
      await sleep(t ? 250 : 1200);
      left = (await send('browsingContext.getTree', {})).contexts.filter((c) => !had.has(c.context));
      if (left.map((c) => c.url).join() === want.join()) break;
    }
    for (const c of left) await send('browsingContext.close', { context: c.context });
    return left.map((c) => c.url);
  };
  const popupChecks = async (name, id, want) => { const left = await opens(id, want); check(`pop-ups: ${name}`, left.join() === want.join(), left.join(', ') || 'no tab'); };
  await popupChecks('an ad is closed', 'ad', []);
  const popupEntry = (await logged(openerId)).find((e) => e.rule?.popup);
  check('pop-ups: the opener\'s log names the filter', popupEntry?.url === POPUP_AD && popupEntry.outcome === 'blocked' && popupEntry.rule.rulesetId === 'ads-easylist' && popupEntry.rule.popup === `||${POPUP_HOST}^$popup`, JSON.stringify(popupEntry));
  check('pop-ups: the counter includes it', (await pageCounts(openerId)) === 1, String(await pageCounts(openerId)));
  await popupChecks('a blank tab sent to an ad is closed', 'blank', []);
  await popupChecks('a redirect to an ad is closed', 'redirect', []);
  await popupChecks('a page that goes to an ad by itself is closed', 'script', []);
  await popupChecks('a page that goes to an ad while it loads is closed', 'inline', []);
  await popupChecks('an ordinary tab stays', 'fine', ['http://fine.velum-test.org/']);
  await popupChecks('a subscribed list\'s filter applies', 'listed', []);
  await popupChecks('a link the user clicked stays', 'link', [POPUP_AD]);
  check('pop-ups: a link opened with the middle button stays', (await opens('link', [POPUP_AD], true, 1)).join() === POPUP_AD);
  await send('browsingContext.navigate', { context: tab, url: 'http://opener.velum/loading.html', wait: 'none' });
  await sleep(1000);
  check('pop-ups: a link clicked while the page still loads stays', (await opens('link', [POPUP_AD], false)).join() === POPUP_AD);
  await popupChecks('an ad opened along with a clicked link is closed', 'other', ['http://fine.velum-test.org/']);
  await opens('ad');
  const fixState = JSON.parse((await ext(`return JSON.stringify(await browser.runtime.sendMessage({ type: 'fix:start', tabId: ${openerId} }));`)).value).state;
  await sleep(1500);
  check('pop-ups: “Fix this site” suspects the host and lets it through while testing', fixState.suspects.some((s) => s.host === POPUP_HOST) && (await opens('ad', [POPUP_AD], false)).join() === POPUP_AD);
  await ext(`await browser.runtime.sendMessage({ type: 'fix:cancel', tabId: ${openerId} });`);
  const setSite = async (site) => { await ext(`await browser.storage.local.set({ sites: ${JSON.stringify(site)} });`); await sleep(1500); };
  await setSite({ 'opener.velum': { enabled: true, allow: [POPUP_HOST] } });
  await popupChecks('a host allowed on the site stays', 'ad', [POPUP_AD]);
  await setSite({ 'opener.velum': { enabled: false } });
  await popupChecks('a paused site opens what it likes', 'ad', [POPUP_AD]);
  await setSite({});
  await popupChecks('protection back on closes ads again', 'ad', []);

  // Malicious-site warning: a security-list host is sent to warning.html before any request.
  seen.length = 0;
  await send('browsingContext.navigate', { context: tab, url: `http://${THREAT_HOST}/x`, wait: 'complete' }).catch(() => {});
  await sleep(1000);
  const { contexts: now } = await send('browsingContext.getTree', {});
  const at = now.find((c) => c.context === tab)?.url ?? '';
  check('malicious host opens the warning page', at.startsWith(`${EXT_ORIGIN}/warning.html`) && !seen.some((s) => s.url.includes(THREAT_HOST)), at);

  // CNAME uncloaking (`dns` API): a first-party name hiding a listed tracker is blocked.
  await chrome(`
    const o = Cc['@mozilla.org/network/native-dns-override;1'].getService(Ci.nsINativeDNSResolverOverride);
    for (const [host, cname] of Object.entries(${JSON.stringify({ ...DIRECT, 'proxied.velum-test.org': 'proxied.google-analytics.com' })})) {
      o.addIPOverride(host, '127.0.0.1');
      o.setCnameOverride(host, cname);
    }
    Services.dns.clearCache(true);
    return 'null';
  `);
  urls = await load('http://test.velum/cname.html');
  check('CNAME: a tracker behind a first-party name is blocked', !urls.some((u) => u.includes('metrics.velum-test.org')), urls.join(', '));
  check('CNAME: aliases of the same site and unlisted hosts load', urls.some((u) => u.includes('edge.velum-test.org')) && urls.some((u) => u.includes('assets.velum-test.org')));
  check('CNAME: requests through a proxy are not looked up', urls.includes('http://proxied.velum-test.org/c.js'));
  await sleep(1000);
  const cnameLog = JSON.parse((await ext(`const k = 'log:${tabId.value}'; return JSON.stringify((await browser.storage.session.get(k))[k]);`)).value);
  const cloaked = cnameLog.entries.find((e) => e.url.includes('metrics.velum-test.org'));
  check('CNAME: request log names the list and the real host', cloaked?.outcome === 'blocked' && cloaked?.rule?.rulesetId === 'trackers-easyprivacy' && cloaked?.rule?.cname === 'metrics.google-analytics.com', JSON.stringify(cloaked?.rule ?? cloaked?.outcome));
  await ext(`const s = (await browser.storage.local.get('settings')).settings ?? {}; await browser.storage.local.set({ settings: { ...s, uncloakCname: false } });`);
  await sleep(1500);
  urls = await load('http://test.velum/cname.html');
  check('CNAME: the switch turns uncloaking off', urls.some((u) => u.includes('metrics.velum-test.org')));
} catch (err) {
  console.error('ERROR', err);
  results.push({ name: 'run', ok: false });
} finally {
  ws.close();
  ff.kill();
  proxy.close();
  await sleep(500);
  rmSync(profile, { recursive: true, force: true });
  // The overlay leaves its work directory without permissions.
  execFileSync('chmod', ['-R', 'u+rwx', etc]);
  rmSync(etc, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
