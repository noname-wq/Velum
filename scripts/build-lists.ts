/**
 * Compiles the filter lists in `src/lists/catalog.ts` into extension assets:
 *
 *   public/rulesets/<rulesetId>.json   DNR static ruleset (network filters)
 *   public/cosmetic/<rulesetId>.css    generic element-hiding CSS
 *   public/cosmetic/<rulesetId>.json   per-site element-hiding selectors
 *   src/lists/generated/index.json     metadata read by wxt.config.ts and the runtime
 *
 * Usage: npm run lists [-- --refresh] [-- --offline] [-- --only=easylist,easyprivacy]
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Filter, FilterConverter } from '@adguard/dnr-converter';
import { RE2 } from '@adguard/re2-wasm';
import { CATALOG, rulesetIdFor, type FilterList } from '../src/lists/catalog';
import type { CompiledIndex, CompiledList, SpecificSelectors } from '../src/lists/compiled';
import { applyConditionals, CHROMIUM_MV3_ENV, resolveIncludes } from './lib/preprocess';
import { mergeDomainRules, type DnrRule } from './lib/optimize';
import { splitList, toHidingCss } from './lib/split';

const ROOT = path.resolve(import.meta.dirname, '..');
const CACHE_DIR = path.join(ROOT, '.cache/lists');
const RULESETS_DIR = path.join(ROOT, 'public/rulesets');
const COSMETIC_DIR = path.join(ROOT, 'public/cosmetic');
const INDEX_FILE = path.join(ROOT, 'src/lists/generated/index.json');
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
/** Chromium caps regex rules per static ruleset at 1000; keep headroom. */
const MAX_REGEX_RULES = 900;
/** Chrome's RE2 memory budget for a single regexFilter (bytes). */
const RE2_MAX_MEMORY = 1979;

const args = new Set(process.argv.slice(2));
const refresh = args.has('--refresh');
const offline = args.has('--offline');
const only = [...args].find((a) => a.startsWith('--only='))?.slice(7).split(',');

// ── Regex validation ────────────────────────────────────────────────────────
// The converter validates regexFilter with chrome.declarativeNetRequest by
// default. In Node we swap in RE2 (the engine Chrome uses). The validator
// singleton isn't part of the package's public exports, so load it by path —
// the same module instance the converter imports.
async function useNodeRegexValidator() {
  const entry = new URL(import.meta.resolve('@adguard/dnr-converter'));
  const mod = (await import(new URL('./re2-regexp/re2-validator.js', entry).href)) as {
    re2Validator: { setValidator(fn: (re: string) => Promise<boolean>) : void };
  };
  mod.re2Validator.setValidator(async (re) => {
    new RE2(re, 'u', RE2_MAX_MEMORY);
    return true;
  });
}

// ── Download with cache ─────────────────────────────────────────────────────
async function fetchText(url: string): Promise<string> {
  const file = path.join(CACHE_DIR, `${createHash('sha1').update(url).digest('hex').slice(0, 16)}.txt`);
  const cached = await stat(file).catch(() => null);
  const fresh = cached && Date.now() - cached.mtimeMs < CACHE_TTL_MS;
  if (cached && (offline || (fresh && !refresh))) return readFile(file, 'utf8');
  if (offline) throw new Error(`offline and not cached: ${url}`);
  try {
    const res = await fetch(url, { headers: { 'user-agent': 'Velum-list-compiler/1.0' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    await mkdir(CACHE_DIR, { recursive: true });
    await writeFile(file, text);
    return text;
  } catch (err) {
    if (cached) {
      console.warn(`  ! ${url}: ${(err as Error).message} — using cached copy`);
      return readFile(file, 'utf8');
    }
    throw err;
  }
}

async function fetchedAt(url: string): Promise<number> {
  const file = path.join(CACHE_DIR, `${createHash('sha1').update(url).digest('hex').slice(0, 16)}.txt`);
  return (await stat(file)).mtimeMs;
}

/** Downloads a list, applies `!#if` blocks and inlines `!#include`s. */
async function loadList(list: FilterList): Promise<string> {
  const top = applyConditionals(await fetchText(list.url), CHROMIUM_MV3_ENV);
  return resolveIncludes(top, list.url, async (url) => applyConditionals(await fetchText(url), CHROMIUM_MV3_ENV));
}

// ── Compile one list ────────────────────────────────────────────────────────
async function compile(list: FilterList, index: number): Promise<CompiledList> {
  const rulesetId = rulesetIdFor(list);
  const text = await loadList(list);
  const { network, cosmetic } = splitList(text);

  const converter = new FilterConverter();
  const [result] = await converter.convert([new Filter(index + 1, network.join('\n'))], {
    maxNumberOfRegexpRules: MAX_REGEX_RULES,
  });
  if (!result) throw new Error('converter returned no ruleset');
  // Merge plain `||host^` blocks into requestDomains rules; this also renumbers
  // ids sequentially (converter ids are hashes).
  const rules = mergeDomainRules(result.ruleset.getDeclarativeRules() as DnrRule[]);
  const regexRules = rules.filter((r) => r.condition.regexFilter).length;

  const specific: SpecificSelectors = {};
  let specificSelectors = 0;
  for (const [host, set] of [...cosmetic.specific].sort(([a], [b]) => a.localeCompare(b))) {
    specific[host] = [...set];
    specificSelectors += set.size;
  }

  await Promise.all([
    writeFile(path.join(RULESETS_DIR, `${rulesetId}.json`), JSON.stringify(rules)),
    writeFile(path.join(COSMETIC_DIR, `${rulesetId}.css`), toHidingCss(cosmetic.generic)),
    writeFile(path.join(COSMETIC_DIR, `${rulesetId}.json`), JSON.stringify(specific)),
  ]);

  const skipped =
    result.errors.length +
    cosmetic.skipped.procedural +
    cosmetic.skipped.scriptlet +
    cosmetic.skipped.invalid +
    cosmetic.skipped.negatedOnly;

  console.log(
    `  ✓ ${list.name.padEnd(26)} ${String(rules.length).padStart(6)} network` +
      ` (${regexRules} regex) · ${String(cosmetic.generic.length).padStart(5)} generic` +
      ` · ${String(specificSelectors).padStart(5)} site-specific · ${skipped} skipped`,
  );

  return {
    id: list.id,
    rulesetId,
    networkFilters: network.length,
    networkRules: rules.length,
    regexRules,
    genericSelectors: cosmetic.generic.length,
    specificHosts: Object.keys(specific).length,
    specificSelectors,
    genericHideHosts: [...cosmetic.genericHideHosts].sort(),
    elemHideHosts: [...cosmetic.elemHideHosts].sort(),
    fetchedAt: Math.round(await fetchedAt(list.url)),
    skipped,
  };
}

// ── Main ────────────────────────────────────────────────────────────────────
async function main() {
  await useNodeRegexValidator();
  if (!only) {
    await rm(RULESETS_DIR, { recursive: true, force: true });
    await rm(COSMETIC_DIR, { recursive: true, force: true });
  }
  await mkdir(RULESETS_DIR, { recursive: true });
  await mkdir(COSMETIC_DIR, { recursive: true });
  await mkdir(path.dirname(INDEX_FILE), { recursive: true });

  const lists = CATALOG.filter((l) => l.url && (!only || only.includes(l.id)));
  console.log(`Compiling ${lists.length} filter lists${offline ? ' (offline)' : ''}…`);

  const compiled: CompiledList[] = [];
  for (const [i, list] of lists.entries()) {
    try {
      compiled.push(await compile(list, i));
    } catch (err) {
      console.warn(`  ✗ ${list.name}: ${(err as Error).message} — not bundled`);
    }
  }

  // With --only, keep previously compiled lists that weren't rebuilt.
  const previous: CompiledList[] = only
    ? ((JSON.parse(await readFile(INDEX_FILE, 'utf8').catch(() => '{"lists":[]}')) as CompiledIndex).lists ?? [])
    : [];
  const merged = [...previous.filter((p) => !compiled.some((c) => c.id === p.id)), ...compiled];
  merged.sort((a, b) => CATALOG.findIndex((l) => l.id === a.id) - CATALOG.findIndex((l) => l.id === b.id));
  const index: CompiledIndex = { builtAt: Date.now(), lists: merged };
  await writeFile(INDEX_FILE, `${JSON.stringify(index, null, 2)}\n`);

  const total = compiled.reduce((n, l) => n + l.networkRules, 0);
  console.log(`Done: ${compiled.length}/${lists.length} lists, ${total.toLocaleString('en')} network rules.`);
  if (compiled.length < lists.length) process.exitCode = 1;
}

await main();
