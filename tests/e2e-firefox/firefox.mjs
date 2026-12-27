// Starts a real Firefox for the end-to-end checks and drives it through WebDriver BiDi.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const EXT = path.resolve(process.argv[2] ?? '.output/firefox-mv2');
if (!existsSync(path.join(EXT, 'manifest.json'))) {
  console.error(`No Firefox build at ${EXT}: run \`npm run build:firefox\` first.`);
  process.exit(1);
}
export const UUID = '6f0f9d39-0d3b-4c39-9f5e-5d3d2f1c9a11';
export const EXT_ORIGIN = `moz-extension://${UUID}`;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Prints checks as they are made; `finish` prints the total and ends the process. */
export function checks() {
  const results = [];
  return {
    check(name, ok, detail = '') {
      results.push({ name, ok });
      console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
    },
    finish() {
      const failed = results.filter((r) => !r.ok).length;
      console.log(`\n${results.length - failed}/${results.length} passed`);
      process.exit(failed ? 1 : 0);
    },
  };
}

/**
 * Firefox in a profile of its own, with a local HTTP proxy (`proxyPort`) standing in for every host.
 *
 * `policy`: an enterprise policy for Velum (`3rdparty.Extensions`). Release builds read
 * policies only from system places (`/etc/firefox/policies/policies.json` on Linux), so
 * Firefox then runs in its own user and mount namespace with an overlay on `/etc` that
 * holds the file. `policyApplied` is false where unprivileged namespaces are not allowed.
 */
export async function launchFirefox({ proxyPort, bidiPort, noProxy = [], policy = null }) {
  const profile = mkdtempSync(path.join(tmpdir(), 'velum-ff-'));
  const etc = policy ? mkdtempSync(path.join(tmpdir(), 'velum-ff-etc-')) : null;
  let policyApplied = !!policy;
  if (etc) {
    mkdirSync(path.join(etc, 'upper/firefox/policies'), { recursive: true });
    mkdirSync(path.join(etc, 'work'));
    writeFileSync(path.join(etc, 'upper/firefox/policies/policies.json'), JSON.stringify({ policies: { '3rdparty': { Extensions: { 'velum@velum.dev': policy } } } }));
    try {
      execFileSync('unshare', ['--user', '--map-root-user', '--mount', 'true'], { stdio: 'ignore' });
    } catch {
      policyApplied = false;
    }
  }
  const prefs = {
    'network.proxy.type': 1,
    'network.proxy.http': '127.0.0.1',
    'network.proxy.http_port': proxyPort,
    'network.proxy.no_proxies_on': noProxy.join(', '),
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
    'dom.security.https_first_pbm': false,
  };
  writeFileSync(path.join(profile, 'user.js'), Object.entries(prefs).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n'));

  const ffArgs = [process.env.FIREFOX ?? 'firefox', '--headless', '--no-remote', '--profile', profile, '--remote-debugging-port', String(bidiPort)];
  const MOUNT = 'mount -t overlay overlay -o "lowerdir=/etc,upperdir=$1,workdir=$2" /etc || exit 1; shift 2; exec "$@"';
  const ff = policyApplied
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

  const close = async () => {
    ws.close();
    ff.kill();
    await sleep(500);
    rmSync(profile, { recursive: true, force: true });
    if (!etc) return;
    // The overlay leaves its work directory without permissions.
    execFileSync('chmod', ['-R', 'u+rwx', etc]);
    rmSync(etc, { recursive: true, force: true });
  };

  await send('session.new', { capabilities: {} });
  await send('webExtension.install', { extensionData: { type: 'path', path: EXT } });
  await sleep(4000); // first-run sync
  const { contexts } = await send('browsingContext.getTree', {});
  // onInstalled opened the welcome page (an extension page we can script); the first tab is ours.
  const extTab = contexts.find((c) => c.url.startsWith(EXT_ORIGIN))?.context;
  if (!extTab) throw new Error(`no extension tab: ${contexts.map((c) => c.url)}`);
  const tab = contexts.find((c) => c.context !== extTab).context;
  /** Runs an async function body in Velum's tab. */
  const ext = async (expr) => (await send('script.evaluate', { expression: `(async () => { ${expr} })()`, target: { context: extTab }, awaitPromise: true })).result;
  return { send, ext, extTab, tab, policyApplied, close };
}
