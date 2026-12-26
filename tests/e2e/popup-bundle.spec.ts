// The popup must open fast, so what it loads is checked in the build itself:
// one import in a shared engine module is enough to pull the list index in.
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { OUTPUT } from './helpers';

/** Every script the popup loads: those of its page and all they import. */
function popupScripts(): Map<string, string> {
  const html = readFileSync(path.join(OUTPUT, 'popup.html'), 'utf8');
  const queue = [...html.matchAll(/(?:src|href)="\/chunks\/([^"]+\.js)"/g)].map((m) => m[1]!);
  const scripts = new Map<string, string>();
  for (let name = queue.pop(); name; name = queue.pop()) {
    if (scripts.has(name)) continue;
    const code = readFileSync(path.join(OUTPUT, 'chunks', name), 'utf8');
    scripts.set(name, code);
    for (const m of code.matchAll(/["'`]\.\/([^"'`]+\.js)["'`]/g)) queue.push(m[1]!);
  }
  return scripts;
}

test('the popup does not load the index of the compiled lists', () => {
  const scripts = popupScripts();
  expect(scripts.size).toBeGreaterThan(1);
  // A field of every list in the index (`CompiledList`).
  expect([...scripts].filter(([, code]) => code.includes('elemHideHosts')).map(([name]) => name)).toEqual([]);
});
