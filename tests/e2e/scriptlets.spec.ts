/// <reference types="chrome" />
import { expect, test } from './fixtures';
import { readScriptletTable, scriptletRegistrations, serve } from './helpers';

/** `set-constant` values whose effect is unambiguous from `String(window[prop])`. */
const VALUES = new Set(['true', 'false', 'null', '0', '1']);
const SET_CONSTANT = new Set(['ubo-set', 'ubo-set-constant', 'ubo-set.js', 'ubo-set-constant.js']);

/**
 * Finds a real `set-constant` filter in the build: a plain window property and
 * a simple value, on a host (or `entity.*`) with no other scriptlets.
 */
function findSetConstant(kind: 'host' | 'entity') {
  const regs = scriptletRegistrations();
  const busy = new Map<string, number>();
  for (const { reg } of regs) for (const h of [...reg.hosts, ...reg.entities]) busy.set(h, (busy.get(h) ?? 0) + 1);
  for (const { reg } of regs) {
    if (!/\/setConstant(\.\d+)?\.js$/.test(reg.file)) continue;
    const table = readScriptletTable(reg.file);
    for (const host of kind === 'host' ? reg.hosts : reg.entities) {
      const calls = table.hosts[host]!;
      if (busy.get(host) !== 1 || calls.length !== 1 || Object.keys(table.except).length) continue;
      const [name, prop, value, ...rest] = table.calls[calls[0]!]!;
      if (SET_CONSTANT.has(name!) && /^[A-Za-z_$][\w$]*$/.test(prop!) && VALUES.has(value!) && !rest.length) {
        return { host, prop: prop!, value: value! };
      }
    }
  }
  throw new Error(`no suitable ${kind} set-constant filter in the build`);
}

const read = (page: import('@playwright/test').Page, prop: string) =>
  page.evaluate((p) => String((window as unknown as Record<string, unknown>)[p]), prop);

test('injects scriptlets into the main world on mapped hosts', async ({ context, sw }) => {
  const { host, prop, value } = findSetConstant('host');
  // Scriptlets are registered after the rulesets, in their own queue.
  await expect
    .poll(() => sw.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).filter((s) => s.id.startsWith('velum-sl:')).length))
    .toBeGreaterThan(0);
  const page = await context.newPage();
  // The page script reads the property as early as it can.
  const url = `https://${host}/velum-test`;
  await serve(page, url, `<!doctype html><script>document.title = String(window[${JSON.stringify(prop)}])</script>`);
  await page.goto(url);
  expect(await page.title()).toBe(value);
  expect(await read(page, prop)).toBe(value);

  // Not on other sites…
  const other = await context.newPage();
  await serve(other, 'https://velum-test.example/', '<!doctype html><p>other</p>');
  await other.goto('https://velum-test.example/');
  expect(await read(other, prop)).toBe('undefined');

  // …and not when the site is paused.
  const root = host.replace(/^www\./, '');
  await sw.evaluate((h) => chrome.storage.local.set({ sites: { [h]: { enabled: false } } }), root);
  await expect
    .poll(async () =>
      sw.evaluate(async () => {
        const scripts = await chrome.scripting.getRegisteredContentScripts();
        return scripts.filter((s) => s.id.startsWith('velum-sl:') && s.excludeMatches?.length).length;
      }),
    )
    .toBeGreaterThan(0);
  const paused = await context.newPage();
  await serve(paused, url, '<!doctype html><p>paused</p>');
  await paused.goto(url);
  expect(await read(paused, prop)).toBe('undefined');
});

// `sw` waits until the engine has finished its first sync.
test('injects entity scriptlets (name.*) on navigation', async ({ context, sw }) => {
  const { host, prop, value } = findSetConstant('entity');
  const page = await context.newPage();
  const url = `https://www.${host.slice(0, -2)}.com/velum-test`;
  await serve(page, url, '<!doctype html><p>entity</p>');
  await page.goto(url);
  await expect.poll(() => read(page, prop)).toBe(value);
});

test('scriptlets come back when the extension is switched off and on again', async ({ context, sw }) => {
  const id = new URL(sw.url()).host;
  const count = (worker: typeof sw) =>
    worker.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).filter((s) => s.world === 'MAIN' && !s.persistAcrossSessions).length);
  await expect.poll(() => count(sw), { timeout: 20_000 }).toBeGreaterThan(0);
  const before = await count(sw);

  const extensions = await context.newPage();
  await extensions.goto('chrome://extensions');
  const restarted = context.waitForEvent('serviceworker', { predicate: (w) => new URL(w.url()).host === id });
  await extensions.evaluate(async (ext) => {
    await chrome.management.setEnabled(ext, false);
    await chrome.management.setEnabled(ext, true);
  }, id);
  const worker = await restarted;
  await expect.poll(() => count(worker), { timeout: 20_000 }).toBe(before);
});
