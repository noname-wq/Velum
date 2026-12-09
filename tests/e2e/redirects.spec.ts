/// <reference types="chrome" />
import { expect, test } from './fixtures';
import { readJson, rulesetFiles, serve } from './helpers';

interface Rule {
  action: { type: string; redirect?: { extensionPath?: string } };
  condition: Record<string, unknown>;
}

/** A real `$redirect` rule for scripts with a plain `||host/path` filter and no other conditions. */
function findRedirect() {
  for (const file of rulesetFiles()) {
    for (const rule of readJson<Rule[]>(`rulesets/${file}`)) {
      const target = rule.action.redirect?.extensionPath;
      const { urlFilter, resourceTypes, ...rest } = rule.condition as { urlFilter?: string; resourceTypes?: string[] };
      if (rule.action.type !== 'redirect' || !target?.endsWith('.js') || Object.keys(rest).length) continue;
      if (!resourceTypes?.includes('script') || !urlFilter || !/^\|\|[a-z0-9.-]+\.[a-z]+\/[\w./-]+$/.test(urlFilter)) continue;
      return { url: `https://${urlFilter.slice(2)}`, target };
    }
  }
  throw new Error('no suitable redirect rule in the build');
}

test('$redirect rules answer with a bundled resource instead of blocking', async ({ context, sw }) => {
  const { url, target } = findRedirect();
  const page = await context.newPage();
  const failed: string[] = [];
  const requested: string[] = [];
  page.on('requestfailed', (r) => failed.push(r.url()));
  page.on('request', (r) => requested.push(r.url()));
  await serve(page, 'https://velum-test.example/', `<!doctype html><script src="${url}"></script>`);
  await page.goto('https://velum-test.example/');

  await expect.poll(() => requested.some((u) => u.startsWith('chrome-extension://') && u.endsWith(target))).toBe(true);
  expect(failed).toEqual([]);
  // The resource is served from the dynamic (per-session) URL, not the extension id.
  const extensionId = new URL(sw.url()).host;
  expect(requested.find((u) => u.endsWith(target))).not.toContain(extensionId);
});
