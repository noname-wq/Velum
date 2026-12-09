// Reads compiled assets from the production build to pick real filters for
// end-to-end tests, so the tests keep working when the upstream lists change.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { CATALOG, rulesetIdFor } from '../../src/lists/catalog';
import type { ScriptletRegistration } from '../../src/lists/compiled';

export const OUTPUT = path.resolve('.output/chrome-mv3');

/** Rulesets enabled on a fresh install. */
export const DEFAULT_RULESETS = CATALOG.filter((l) => l.defaultEnabled).map(rulesetIdFor);

export function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(path.join(OUTPUT, file), 'utf8')) as T;
}

export interface ScriptletTable {
  calls: string[][];
  hosts: Record<string, number[]>;
  except: Record<string, number[]>;
}

/** Parses the data lines of a generated scriptlet file. */
export function readScriptletTable(file: string): ScriptletTable {
  const code = readFileSync(path.join(OUTPUT, file), 'utf8');
  const line = (name: string) => JSON.parse(new RegExp(`^var ${name} = (.*);$`, 'm').exec(code)![1]!);
  return { calls: line('CALLS'), hosts: line('HOSTS'), except: line('EXCEPT') };
}

export function scriptletRegistrations(): { rulesetId: string; reg: ScriptletRegistration }[] {
  return DEFAULT_RULESETS.filter((id) => existsSync(path.join(OUTPUT, `scriptlets/${id}.json`))).flatMap((rulesetId) =>
    readJson<ScriptletRegistration[]>(`scriptlets/${rulesetId}.json`).map((reg) => ({ rulesetId, reg })),
  );
}

export function rulesetFiles(): string[] {
  return readdirSync(path.join(OUTPUT, 'rulesets')).filter((f) => DEFAULT_RULESETS.includes(f.replace(/\.json$/, '')));
}

/** Serves `body` at `url` and answers every other request with an empty 200. */
export async function serve(page: Page, url: string, body: string) {
  await page.route('**/*', (route) =>
    route.request().url() === url
      ? route.fulfill({ contentType: 'text/html', body })
      : route.fulfill({ status: 200, body: '' }),
  );
}
