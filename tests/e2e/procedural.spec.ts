/// <reference types="chrome" />
import { expect, test } from './fixtures';
import { DEFAULT_RULESETS, readJson, serve } from './helpers';
import { parseProcedural } from '../../src/engine/procedural';
import type { CompiledIndex } from '../../src/lists/compiled';
import { readFileSync } from 'node:fs';

const COMPILED = JSON.parse(readFileSync('src/lists/generated/index.json', 'utf8')) as CompiledIndex;

const SIMPLE = /^([a-z]+)?((?:[.#][A-Za-z][\w-]*)+)$/;

/** A real `sel:has-text(text)` filter whose element can be recreated from `sel`. */
function findHasText() {
  for (const list of COMPILED.lists) {
    if (!DEFAULT_RULESETS.includes(list.rulesetId) || !list.proceduralHosts) continue;
    const map = readJson<Record<string, string[]>>(`cosmetic/${list.rulesetId}.procedural.json`);
    for (const [host, selectors] of Object.entries(map)) {
      if (host.endsWith('.*') || COMPILED.lists.some((l) => l.elemHideHosts.includes(host))) continue;
      for (const selector of selectors) {
        const parsed = parseProcedural(selector);
        if (!parsed || parsed.action.type !== 'hide' || parsed.tasks.length !== 2) continue;
        const [query, text] = parsed.tasks;
        if (query?.op !== 'query' || text?.op !== 'has-text' || text.text.startsWith('/')) continue;
        const m = SIMPLE.exec(query.css);
        if (!m) continue;
        const id = /#([\w-]+)/.exec(m[2]!)?.[1];
        const classes = [...m[2]!.matchAll(/\.([\w-]+)/g)].map((c) => c[1]).join(' ');
        const tag = m[1] ?? 'div';
        const attrs = `${id ? ` id="${id}"` : ''}${classes ? ` class="${classes}"` : ''}`;
        return { host, selector, html: `<${tag}${attrs}>${text.text}</${tag}><${tag}${attrs}>unrelated</${tag}>` };
      }
    }
  }
  throw new Error('no suitable :has-text filter in the build');
}

// `sw` waits until the engine has finished its first sync.
test('procedural filters hide matching elements only', async ({ context, sw }) => {
  const { host, html } = findHasText();
  const page = await context.newPage();
  const url = `https://${host}/velum-test`;
  await serve(page, url, `<!doctype html><body><main>${html}</main></body>`);
  await page.goto(url);
  const shown = () => page.evaluate(() => [...document.querySelectorAll('main > *')].map((el) => getComputedStyle(el).display));
  await expect.poll(shown).toEqual(['none', expect.not.stringMatching(/^none$/)]);

  // Elements added later are handled too.
  await page.evaluate((h) => document.querySelector('main')!.insertAdjacentHTML('beforeend', h), html);
  await expect.poll(shown).toEqual(['none', expect.not.stringMatching(/^none$/), 'none', expect.not.stringMatching(/^none$/)]);
});
