// A real private window with Velum allowed in it: pages are protected, and nothing about them reaches the disk.
import http from 'node:http';
import { checks, EXT_ORIGIN, launchFirefox, sleep } from './firefox.mjs';

const TRACKER = 'http://www.google-analytics.com/velum-collect.js';
const proxy = http.createServer((req, res) => {
  const page = !req.url.endsWith('.js');
  res.writeHead(200, { 'content-type': page ? 'text/html' : 'text/javascript' });
  res.end(page ? `<!doctype html><title>p</title><script src="${TRACKER}"></script>` : 'window.tracked = true;');
});
await new Promise((r) => proxy.listen(0, '127.0.0.1', r));

const { check, finish } = checks();
let firefox;
try {
  firefox = await launchFirefox({ proxyPort: proxy.address().port, bidiPort: process.env.VELUM_FIREFOX_PORT ?? '9341' });
  const { send } = firefox;
  // “Run in Private Windows”, as about:addons sets it; the add-on restarts and its pages close.
  const { contexts: windows } = await send('browsingContext.getTree', { 'moz:scope': 'chrome' });
  const allowed = await send('script.evaluate', {
    expression: `(async () => {
      const { ExtensionPermissions } = ChromeUtils.importESModule('resource://gre/modules/ExtensionPermissions.sys.mjs');
      const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
      await ExtensionPermissions.add('velum@velum.dev', { permissions: ['internal:privateBrowsingAllowed'], origins: [] });
      await (await AddonManager.getAddonByID('velum@velum.dev')).reload();
      return 'ok';
    })()`,
    target: { context: windows[0].context },
    awaitPromise: true,
  });
  if (allowed.result?.value !== 'ok') throw new Error(`private access: ${JSON.stringify(allowed)}`);
  await sleep(3000);
  const { context: page } = await send('browsingContext.create', { type: 'tab' });
  await send('browsingContext.navigate', { context: page, url: `${EXT_ORIGIN}/dashboard.html#/settings`, wait: 'complete' });
  const ext = async (body) => {
    const r = await send('script.evaluate', { expression: `(async () => JSON.stringify(await (async () => { ${body} })()))()`, target: { context: page }, awaitPromise: true });
    if (r.type === 'exception') throw new Error(r.exceptionDetails.text);
    return JSON.parse(r.result.value ?? 'null');
  };
  check('Velum runs in private windows', await ext('return browser.extension.isAllowedIncognitoAccess();'));

  const onDisk = () => ext(`
    const all = await browser.storage.local.get(null);
    const days = Object.values(all.insights?.days ?? {});
    return { lifetime: all.stats?.lifetimeBlocked ?? 0, report: days.reduce((n, d) => n + d.blocked, 0), text: JSON.stringify(all) };`);
  /** Opens a page, waits for its block in the request log, then closes it. */
  const visit = async (host, incognito) => {
    const tabId = await ext(incognito
      ? `return (await browser.windows.create({ incognito: true, url: 'http://${host}/' })).tabs[0].id;`
      : `return (await browser.tabs.create({ url: 'http://${host}/' })).id;`);
    let log = null;
    for (let i = 0; i < 40 && !log?.blocked; i++) {
      await sleep(250);
      log = await ext(`
        const log = (await browser.storage.session.get('log:${tabId}'))['log:${tabId}'];
        const block = log?.entries.find((e) => e.url.includes('velum-collect'));
        return { private: log?.private ?? false, blocked: block?.outcome === 'blocked' };`);
    }
    await sleep(1000);
    await ext(`await browser.tabs.remove(${tabId}); return null;`);
    return log;
  };
  const settled = async (test) => {
    let now = await onDisk();
    for (let i = 0; i < 60 && !test(now); i++) {
      await sleep(250);
      now = await onDisk();
    }
    return now;
  };

  const before = await onDisk();
  const secret = await visit('secret.velum-test.org', true);
  check('a private page is protected, its log marked private', secret.private && secret.blocked, JSON.stringify(secret));
  const open = await visit('open.velum-test.org', false);
  check('an ordinary page is protected', !open.private && open.blocked, JSON.stringify(open));
  const after = await settled((d) => d.lifetime > before.lifetime && d.report > before.report);
  await sleep(1000);
  check('the lifetime counter has the ordinary page only', (await onDisk()).lifetime === before.lifetime + 1, `${before.lifetime} → ${after.lifetime}`);
  check('the privacy report has the ordinary page only', (await onDisk()).report === before.report + 1, `${before.report} → ${after.report}`);
  check('the private site is nowhere on disk', !after.text.includes('secret.velum-test'));
} catch (err) {
  check('run', false, String(err?.stack ?? err));
} finally {
  proxy.close();
  await firefox?.close();
}
finish();
