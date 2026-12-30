/**
 * Compiles the filter lists in `src/lists/catalog.ts` into extension assets:
 *
 *   public/rulesets/<rulesetId>.json              DNR static ruleset (network filters)
 *   public/sources/<rulesetId>.json               source filter text per DNR rule (request log)
 *   public/cosmetic/<rulesetId>.css               generic element-hiding CSS (static part)
 *   public/cosmetic/<rulesetId>.generic.json      lazily applied generic selectors and their site exceptions
 *   public/cosmetic/<rulesetId>.json              per-site element-hiding selectors
 *   public/cosmetic/<rulesetId>.procedural.json   per-site procedural selectors
 *   public/scriptlets/<rulesetId>/<fn>[.any].js   MAIN-world scriptlet scripts
 *   public/scriptlets/<rulesetId>.json            where to register them
 *   public/scriptlets/<rulesetId>.frames.json     calls for the frames inside a site (`host>>`)
 *   public/scriptlets/lib/<fn>.js, index.json     code-only scriptlet runners (filter updates)
 *   public/redirects/*                            `$redirect` resources
 *   public/threats/<rulesetId>.json               hosts of security lists (malicious-site warning)
 *   public/skips/<rulesetId>.json                `$urlskip` filters (redirectors to skip, `src/engine/url-skip-core.ts`)
 *   public/popups/<rulesetId>.json               `$popup` filters (tabs opened by pages, `src/engine/popups.ts`)
 *   public/modifiers/<rulesetId>.json            `$replace`, `$redirect-rule` and `$cname` filters (Firefox only, `src/engine/modifiers.ts`)
 *   public/html/<rulesetId>.json                 HTML filters (Firefox only, `src/engine/html-filter.ts`)
 *   public/tweaks/index.json                      compiled filter tweaks (`src/lists/tweaks.ts`)
 *   src/lists/generated/index.json                metadata read by wxt.config.ts and the runtime,
 *                                                 with the build id filter updates are keyed by
 *
 * Usage: npm run lists [-- --refresh] [-- --offline] [-- --only=easylist,easyprivacy]
 */
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Filter, FilterConverter } from '@adguard/dnr-converter';
import { RE2 } from '@adguard/re2-wasm';
import { CATALOG, rulesetIdFor, type FilterList } from '../src/lists/catalog';
import type { CompiledIndex, CompiledList, ScriptletRegistration, SpecificSelectors } from '../src/lists/compiled';
import type { LazyGeneric } from '../src/engine/generic';
import { pageExceptionHost, pageExceptionRule, popupRuleOf, splitPopup, type SourcedPopupRule } from '../src/engine/popups-core';
import { blockedHosts } from '../src/engine/threats-core';
import { isModifier, modifierData, readModifier } from '../src/engine/modifiers-compile';
import { modifierCount, type ModifierData } from '../src/engine/modifiers-core';
import { isUrlSkip, splitUrlSkip, urlSkips, type UrlSkip } from './lib/url-skips';
import { converterFilter, isTrackerPage } from '../src/lists/network-options';
import { applyConditionals, CHROMIUM_MV3_ENV, FIREFOX_ENV, resolveIncludes } from '../src/lists/preprocess';
import { cancelledBy, withoutCancelled } from './lib/badfilter';
import { mergeDomainRules, type DnrRule } from './lib/optimize';
import { HttpError, isPassingFailure, retry } from './lib/retry';
import { isSupportedProcedural, isValidSelector, splitList, toHidingCss, type SplitResult } from './lib/split';
import { compileTweaks, TWEAKS_FILE } from '../src/engine/tweaks-core';
import { setMessages } from '../src/i18n';
import en from '../public/_locales/en/messages.json' with { type: 'json' };
import { collectHtmlFilters } from './lib/html';
import { emitRunners, emitScriptletFiles, mergeExceptions, OWN_SCRIPTLET_NAMES } from './lib/scriptlets';
import { REDIRECTS_PATH, redirectSourceDir, resolveRedirects } from './lib/redirects';

const ROOT = path.resolve(import.meta.dirname, '..');
const CACHE_DIR = path.join(ROOT, '.cache/lists');
const RULESETS_DIR = path.join(ROOT, 'public/rulesets');
const SOURCES_DIR = path.join(ROOT, 'public/sources');
const COSMETIC_DIR = path.join(ROOT, 'public/cosmetic');
const SCRIPTLETS_DIR = path.join(ROOT, 'public/scriptlets');
const REDIRECTS_DIR = path.join(ROOT, `public${REDIRECTS_PATH}`);
const THREATS_DIR = path.join(ROOT, 'public/threats');
const POPUPS_DIR = path.join(ROOT, 'public/popups');
const SKIPS_DIR = path.join(ROOT, 'public/skips');
const HTML_DIR = path.join(ROOT, 'public/html');
const MODIFIERS_DIR = path.join(ROOT, 'public/modifiers');
const TWEAKS_DIR = path.join(ROOT, 'public/tweaks');
const INDEX_FILE = path.join(ROOT, 'src/lists/generated/index.json');
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
/** A list server that fails for a moment gets more tries; one that hangs is given up on. */
const DOWNLOAD_RETRY_DELAYS = [2_000, 5_000, 15_000];
const DOWNLOAD_TIMEOUT_MS = 60_000;
/** Chromium caps regex rules per static ruleset at 1000; keep headroom. */
const MAX_REGEX_RULES = 900;
/** Chromium's guaranteed static-rule quota; default-enabled lists must fit. */
const DEFAULT_RULE_BUDGET = 30_000;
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
    // WASM memory is not garbage collected.
    new RE2(re, 'u', RE2_MAX_MEMORY).delete();
    return true;
  });
}

// ── Download with cache ─────────────────────────────────────────────────────
const cacheFile = (url: string) =>
  path.join(CACHE_DIR, `${createHash('sha1').update(url).digest('hex').slice(0, 16)}.txt`);

/**
 * When each cached list was downloaded, kept beside the cache rather than read
 * from file times: a sources zip (Firefox Add-ons review) does not keep those
 * exactly, and the times end up in the compiled index.
 */
const FETCHED_FILE = path.join(CACHE_DIR, 'fetched.json');
let fetchedTimes: Promise<Record<string, number>> | undefined;
const loadFetchedTimes = () =>
  (fetchedTimes ??= readFile(FETCHED_FILE, 'utf8')
    .then((t) => JSON.parse(t) as Record<string, number>)
    .catch((): Record<string, number> => ({})));
let fetchedSaved = Promise.resolve();

/** Each list is read once per run, though it is resolved for both browsers. */
const texts = new Map<string, Promise<string>>();
const fetchText = (url: string) => {
  let text = texts.get(url);
  if (!text) texts.set(url, (text = download(url)));
  return text;
};

async function download(url: string): Promise<string> {
  const file = cacheFile(url);
  const cached = await stat(file).catch(() => null);
  const fresh = cached && Date.now() - cached.mtimeMs < CACHE_TTL_MS;
  if (cached && (offline || (fresh && !refresh))) return readFile(file, 'utf8');
  if (offline) throw new Error(`offline and not cached: ${url}`);
  try {
    const text = await retry(
      async () => {
        const res = await fetch(url, {
          headers: { 'user-agent': 'Velum-list-compiler/1.0' },
          signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
        });
        if (!res.ok) throw new HttpError(res.status);
        return res.text();
      },
      {
        // With a copy to fall back on, one try is enough (and working offline stays quick).
        delays: cached ? [] : DOWNLOAD_RETRY_DELAYS,
        retryable: isPassingFailure,
        onRetry: (err, delay) => console.warn(`  ! ${url}: ${err.message} — trying again in ${delay / 1000} s`),
      },
    );
    await mkdir(CACHE_DIR, { recursive: true });
    await writeFile(file, text);
    const times = await loadFetchedTimes();
    times[url] = Date.now();
    // Includes may download in parallel: write one copy at a time.
    await (fetchedSaved = fetchedSaved.then(() => writeFile(FETCHED_FILE, `${JSON.stringify(times, null, 2)}\n`)));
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
  return (await loadFetchedTimes())[url] ?? (await stat(cacheFile(url))).mtimeMs;
}

/** Downloads a list, applies `!#if` blocks and inlines `!#include`s. */
async function loadList(list: FilterList, env = CHROMIUM_MV3_ENV): Promise<string> {
  const top = applyConditionals(await fetchText(list.url), env);
  return resolveIncludes(top, list.url, async (url) => applyConditionals(await fetchText(url), env));
}

// ── Compile one list ────────────────────────────────────────────────────────
interface Shared {
  /** Scriptlet exceptions from every list in this build. */
  scriptletExceptions: ReturnType<typeof mergeExceptions>;
  /** Sites without scriptlets (`$document`, `$elemhide`, `$jsinject`…) from every list in this build. */
  noScriptletHosts: Set<string>;
  /** `$generichide` sites from every list in this build. */
  genericHideHosts: Set<string>;
  /** Redirect resource files used by any list. */
  redirects: Set<string>;
}

const sortedRecord = (map: Map<string, Set<string>>) => {
  const out: SpecificSelectors = {};
  let count = 0;
  for (const [host, set] of [...map].sort(([a], [b]) => a.localeCompare(b))) {
    out[host] = [...set];
    count += set.size;
  }
  return { record: out, count };
};

/** Network filters → DNR rules, each with its source filter for the request log. */
async function convertFilters(filters: string[], filterId: number) {
  const converter = new FilterConverter();
  const [result] = await converter.convert([new Filter(filterId, filters.join('\n'))], {
    maxNumberOfRegexpRules: MAX_REGEX_RULES,
    resourcesPath: REDIRECTS_PATH,
    withSourceMap: true,
  });
  if (!result) throw new Error('converter returned no ruleset');
  const converted = (await result.ruleset.getDeclarativeRules()) as DnrRule[];
  const rules = await Promise.all(
    converted.map(async (rule): Promise<DnrRule> => {
      const [first] = await result.ruleset.getRulesById(rule.id);
      return first ? { ...rule, source: first.sourceRule } : rule;
    }),
  );
  return { rules, errors: result.errors.length };
}

/**
 * `$popup` filters of a list (see `popups-core.ts`), converted apart from the
 * network filters: they apply to tabs that pages open and use no DNR rules.
 */
async function compilePopups(filters: Map<string, string>, network: string[], filterId: number) {
  const { rules, errors } = filters.size ? await convertFilters([...filters.keys()], filterId) : { rules: [], errors: 0 };
  const converted = rules.flatMap((r): DnrRule[] => {
    const rule = popupRuleOf(r);
    return rule ? [{ id: r.id, ...rule, source: filters.get(r.source ?? '') ?? r.source }] : [];
  });
  const popups = mergeDomainRules(converted).map(({ id: _, source, ...rule }): SourcedPopupRule => ({ rule, source: source ?? '' }));
  // Without pop-up filters of its own a list may still except whole sites from the others'.
  for (const source of network) {
    const host = pageExceptionHost(source);
    if (host) popups.push({ rule: pageExceptionRule(host), source });
  }
  return { popups, errors };
}

/** `$replace`, `$redirect-rule` and `$cname` filters of a list whose `!#if` blocks were resolved for Firefox. */
async function compileModifiers(text: string, list: FilterList, filterId: number): Promise<ModifierData> {
  const lines = splitList(text, { trusted: list.trusted }).network.filter(isModifier).flatMap((f) => {
    const line = readModifier(f);
    // Editing responses can do anything to a page: only the lists that may use `trusted-*` scriptlets do it.
    return line && (line.kind !== 'replace' || list.trusted) ? [line] : [];
  });
  if (!lines.length) return { replace: [], redirects: [], noUncloak: [] };
  const { rules } = await resolveRedirects((await convertFilters([...new Set(lines.map((l) => l.filter))], filterId)).rules);
  return modifierData(lines, rules.map((rule) => ({ rule, source: rule.source ?? '' }))).data;
}

async function compile(list: FilterList, index: number, split: SplitResult, firefox: string, shared: Shared): Promise<CompiledList> {
  const rulesetId = rulesetIdFor(list);
  const { cosmetic } = split;
  const html = collectHtmlFilters(firefox);
  const modifiers = await compileModifiers(firefox, list, index + 1);
  const network: string[] = [];
  /** What the converter is given for a filter (`$script,popup` without its pop-up part, `$from=` as `$domain=`) → the filter in the list. */
  const mixed = new Map<string, string>();
  const popupFilters = new Map<string, string>();
  const skipFilters: UrlSkip[] = [];
  let trackerPages = 0;
  let unusedSkips = 0;
  let firefoxOnly = 0;
  for (const filter of split.network) {
    if (isModifier(filter)) {
      firefoxOnly++;
      continue;
    }
    if (isUrlSkip(filter)) {
      const skip = splitUrlSkip(filter);
      if (skip) skipFilters.push(skip);
      else unusedSkips++;
      continue;
    }
    if (isTrackerPage(filter)) {
      trackerPages++;
      continue;
    }
    const { popup, rest } = splitPopup(converterFilter(filter));
    if (popup) popupFilters.set(popup, filter);
    if (rest) network.push(rest);
    if (rest && rest !== filter) mixed.set(rest, filter);
  }

  const converted = await convertFilters(network, index + 1);
  const { popups, errors: popupErrors } = await compilePopups(popupFilters, network, index + 1);
  const skips = skipFilters.length
    ? urlSkips(skipFilters, (await convertFilters([...new Set(skipFilters.map((s) => s.page))], index + 1)).rules)
    : [];
  unusedSkips += skipFilters.length - skips.length;
  const named = converted.rules.map((r) => (r.source && mixed.has(r.source) ? { ...r, source: mixed.get(r.source)! } : r));
  const redirected = await resolveRedirects(named);
  for (const f of redirected.used) shared.redirects.add(f);
  // Merge plain `||host^` blocks into requestDomains rules; this also renumbers
  // ids sequentially (converter ids are hashes).
  const optimised = mergeDomainRules(redirected.rules);
  const rules = optimised.map(({ source: _, ...rule }) => rule);
  const sources = optimised.map((r) => r.source ?? '');
  const regexRules = rules.filter((r) => r.condition.regexFilter).length;
  const redirectRules = rules.filter((r) => r.action.type === 'redirect' && (r.action.redirect as { extensionPath?: string })?.extensionPath).length;

  const specific = sortedRecord(cosmetic.specific);
  const procedural = sortedRecord(cosmetic.procedural);
  const lazy = sortedRecord(cosmetic.lazyGeneric);
  const lifted = sortedRecord(cosmetic.genericExceptions);
  const lazyData: LazyGeneric = { keyed: lazy.record, except: lifted.record };

  const scriptlets = emitScriptletFiles(rulesetId, split.scriptlets, shared.scriptletExceptions, {
    noScriptletHosts: shared.noScriptletHosts,
    genericHideHosts: shared.genericHideHosts,
  });
  const registrations: ScriptletRegistration[] = scriptlets.files.map((f) => ({
    file: f.file,
    hosts: f.hosts,
    entities: f.entities,
    ...(f.all ? { all: true as const } : {}),
  }));
  // Security lists: the hosts they block outright get a warning page instead of a silent block.
  const threatHosts = list.category === 'security' ? blockedHosts(rules) : [];

  await rm(path.join(SCRIPTLETS_DIR, rulesetId), { recursive: true, force: true });
  if (scriptlets.files.length) await mkdir(path.join(SCRIPTLETS_DIR, rulesetId), { recursive: true });

  await Promise.all([
    writeFile(path.join(RULESETS_DIR, `${rulesetId}.json`), JSON.stringify(rules)),
    writeFile(path.join(SOURCES_DIR, `${rulesetId}.json`), JSON.stringify(sources)),
    writeFile(path.join(COSMETIC_DIR, `${rulesetId}.css`), toHidingCss(cosmetic.generic)),
    writeFile(path.join(COSMETIC_DIR, `${rulesetId}.json`), JSON.stringify(specific.record)),
    lazy.count ? writeFile(path.join(COSMETIC_DIR, `${rulesetId}.generic.json`), JSON.stringify(lazyData)) : null,
    procedural.count
      ? writeFile(path.join(COSMETIC_DIR, `${rulesetId}.procedural.json`), JSON.stringify(procedural.record))
      : null,
    scriptlets.files.length
      ? writeFile(path.join(SCRIPTLETS_DIR, `${rulesetId}.json`), JSON.stringify(registrations))
      : null,
    ...scriptlets.files.map((f) => writeFile(path.join(ROOT, 'public', f.file), f.code)),
    scriptlets.frames
      ? writeFile(path.join(SCRIPTLETS_DIR, `${rulesetId}.frames.json`), JSON.stringify(scriptlets.frames))
      : rm(path.join(SCRIPTLETS_DIR, `${rulesetId}.frames.json`), { force: true }),
    html.count || Object.keys(html.except).length
      ? writeFile(path.join(HTML_DIR, `${rulesetId}.json`), JSON.stringify({ filters: html.filters, except: html.except }))
      : null,
    modifierCount(modifiers) ? writeFile(path.join(MODIFIERS_DIR, `${rulesetId}.json`), JSON.stringify(modifiers)) : null,
    skips.length ? writeFile(path.join(SKIPS_DIR, `${rulesetId}.json`), JSON.stringify(skips)) : null,
    popups.length ? writeFile(path.join(POPUPS_DIR, `${rulesetId}.json`), JSON.stringify(popups)) : null,
    threatHosts.length ? writeFile(path.join(THREATS_DIR, `${rulesetId}.json`), JSON.stringify(threatHosts)) : null,
  ]);

  const s = split.scriptlets.skipped;
  const skipped =
    converted.errors +
    popupErrors +
    unusedSkips +
    firefoxOnly +
    trackerPages +
    cosmetic.skipped.procedural +
    cosmetic.skipped.script +
    cosmetic.skipped.invalid +
    cosmetic.skipped.negatedOnly +
    s.unsupported +
    s.untrusted +
    s.invalid;

  console.log(
    `  ✓ ${list.name.padEnd(26)} ${String(rules.length).padStart(6)} network` +
      ` (${regexRules} regex, ${redirectRules} redirect) · ${String(cosmetic.generic.length + lazy.count).padStart(5)} generic` +
      ` · ${String(specific.count).padStart(5)} site-specific · ${String(procedural.count).padStart(4)} procedural` +
      ` · ${String(scriptlets.calls).padStart(5)} scriptlets (${scriptlets.files.length} files)` +
      (scriptlets.frames ? ` · ${scriptlets.frames.calls.length} for frames inside ${Object.keys(scriptlets.frames.hosts).length} sites` : '') +
      (popups.length ? ` · ${popups.length} pop-up` : '') +
      (skips.length ? ` · ${skips.length} redirectors` : '') +
      (html.count ? ` · ${html.count} HTML (Firefox${html.skipped ? `, ${html.skipped} skipped` : ''})` : '') +
      (modifierCount(modifiers)
        ? ` · ${modifiers.replace.length} replace, ${modifiers.redirects.length} redirect-rule, ${modifiers.noUncloak.length} cname (Firefox)`
        : '') +
      (threatHosts.length ? ` · ${threatHosts.length} dangerous hosts` : '') +
      ` · ${skipped} skipped`,
  );

  return {
    id: list.id,
    rulesetId,
    networkFilters: split.network.length,
    networkRules: rules.length,
    regexRules,
    redirectRules,
    genericSelectors: cosmetic.generic.length,
    lazyGenericSelectors: lazy.count,
    specificHosts: Object.keys(specific.record).length,
    specificSelectors: specific.count,
    proceduralHosts: Object.keys(procedural.record).length,
    proceduralSelectors: procedural.count,
    scriptletHosts: scriptlets.hosts,
    scriptletCalls: scriptlets.calls,
    scriptletFiles: scriptlets.files.length,
    ...(scriptlets.frames ? { frameScriptlets: scriptlets.frames.calls.length } : {}),
    popupRules: popups.length,
    ...(skips.length ? { skipFilters: skips.length } : {}),
    ...(html.count || Object.keys(html.except).length ? { htmlFilters: html.count + Object.keys(html.except).length } : {}),
    ...(modifierCount(modifiers) ? { modifiers: modifierCount(modifiers) } : {}),
    threatHosts: threatHosts.length,
    genericHideHosts: [...cosmetic.genericHideHosts].sort(),
    elemHideHosts: [...cosmetic.elemHideHosts].sort(),
    fetchedAt: Math.round(await fetchedAt(list.url)),
    skipped,
  };
}

/**
 * Copies every redirect resource: the ones the rulesets use, and the rest for
 * `$redirect` filters the user writes (“My filters”, subscriptions).
 */
async function writeRedirects() {
  await mkdir(REDIRECTS_DIR, { recursive: true });
  const source = redirectSourceDir();
  for (const f of await readdir(source)) await copyFile(path.join(source, f), path.join(REDIRECTS_DIR, f));
}

/** Code-only runners for every AdGuard scriptlet and Velum's own, so filter updates can add calls as data. */
async function writeRunners(): Promise<Record<string, string>> {
  // The package does not export its name list; read it next to the entry point.
  const entry = new URL(import.meta.resolve('@adguard/scriptlets'));
  const corelibs = JSON.parse(await readFile(new URL('./scriptlets.corelibs.json', entry), 'utf8')) as { scriptlets: { names: string[] }[] };
  const { files, index } = emitRunners([...corelibs.scriptlets.flatMap((s) => s.names), ...OWN_SCRIPTLET_NAMES]);
  const dir = path.join(SCRIPTLETS_DIR, 'lib');
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await Promise.all([
    ...files.map((f) => writeFile(path.join(ROOT, 'public', f.file), f.code)),
    writeFile(path.join(dir, 'index.json'), JSON.stringify(index)),
  ]);
  return index;
}

/**
 * Site tweaks (`src/lists/tweaks.ts`) compiled with the parser of the user's
 * filters. A tweak filter Velum cannot apply as written fails the build.
 */
async function writeTweaks(runners: Record<string, string>): Promise<number> {
  // Problems are written through the message files: read them in English.
  setMessages('en', en);
  const { data, problems } = compileTweaks({
    checks: { isValidSelector, isSupportedProcedural },
    scriptletNames: new Set(Object.keys(runners)),
  });
  if (problems.length) throw new Error(`Site tweaks have problems:\n  ${problems.join('\n  ')}`);
  await rm(TWEAKS_DIR, { recursive: true, force: true });
  await mkdir(TWEAKS_DIR, { recursive: true });
  await writeFile(path.join(ROOT, 'public', TWEAKS_FILE), JSON.stringify(data));
  return Object.keys(data).length;
}

/**
 * Build id: a hash of every generated file the extension bundles. Filter
 * updates are published per build id, so an update always applies to the
 * exact data it was diffed against.
 */
async function buildId(): Promise<string> {
  const hash = createHash('sha256');
  const walk = async (dir: string): Promise<string[]> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const out: string[] = [];
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) out.push(...(await walk(full)));
      else out.push(full);
    }
    return out;
  };
  const dirs = [RULESETS_DIR, SOURCES_DIR, COSMETIC_DIR, SCRIPTLETS_DIR, REDIRECTS_DIR, THREATS_DIR, POPUPS_DIR, SKIPS_DIR, HTML_DIR, MODIFIERS_DIR, TWEAKS_DIR];
  const files = (await Promise.all(dirs.map(walk))).flat().sort();
  for (const f of files) {
    hash.update(path.relative(ROOT, f).split(path.sep).join('/'));
    hash.update('\0');
    hash.update(await readFile(f));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}

// ── Main ────────────────────────────────────────────────────────────────────
async function main() {
  await useNodeRegexValidator();
  if (!only) {
    for (const dir of [RULESETS_DIR, SOURCES_DIR, COSMETIC_DIR, SCRIPTLETS_DIR, REDIRECTS_DIR, THREATS_DIR, POPUPS_DIR, SKIPS_DIR, HTML_DIR, MODIFIERS_DIR]) {
      await rm(dir, { recursive: true, force: true });
    }
  }
  for (const dir of [RULESETS_DIR, SOURCES_DIR, COSMETIC_DIR, SCRIPTLETS_DIR, THREATS_DIR, POPUPS_DIR, SKIPS_DIR, HTML_DIR, MODIFIERS_DIR]) await mkdir(dir, { recursive: true });
  await mkdir(path.dirname(INDEX_FILE), { recursive: true });

  const lists = CATALOG.filter((l) => l.url && (!only || only.includes(l.id)));
  console.log(`Compiling ${lists.length} filter lists${offline ? ' (offline)' : ''}…`);

  // Pass 1: download and split every list, so that scriptlet exceptions,
  // site exceptions (`$document`, `$elemhide`, `$jsinject`…) and `$badfilter`
  // from one list also apply to the others, as they would in a single filtering engine.
  const texts = new Map<string, string>();
  for (const list of lists) {
    try {
      texts.set(list.id, await loadList(list));
    } catch (err) {
      console.warn(`  ✗ ${list.name}: ${(err as Error).message} — not bundled`);
    }
  }
  // Only lists that are on by default cancel filters of others: a regional list
  // the user never switched on must not weaken EasyList.
  const cancelledEverywhere = new Set(lists.filter((l) => l.defaultEnabled).flatMap((l) => [...cancelledBy(texts.get(l.id) ?? '')]));
  const splits = new Map<string, SplitResult>();
  for (const list of lists) {
    const text = texts.get(list.id);
    if (text === undefined) continue;
    const { text: kept, removed } = withoutCancelled(text, new Set([...cancelledEverywhere, ...cancelledBy(text)]));
    if (removed) console.log(`  – ${list.name}: ${removed} filters cancelled by $badfilter`);
    splits.set(list.id, splitList(kept, { trusted: list.trusted, allLazy: list.consent }));
  }
  // HTML and modifier filters run in Firefox only, and the lists have `!#if` blocks for it.
  const firefoxTexts = new Map<string, string>();
  for (const list of lists) if (splits.has(list.id)) firefoxTexts.set(list.id, await loadList(list, FIREFOX_ENV));
  const cancelledInFirefox = new Set(lists.filter((l) => l.defaultEnabled).flatMap((l) => [...cancelledBy(firefoxTexts.get(l.id) ?? '')]));
  for (const [id, text] of firefoxTexts) firefoxTexts.set(id, withoutCancelled(text, new Set([...cancelledInFirefox, ...cancelledBy(text)])).text);
  const shared: Shared = {
    scriptletExceptions: mergeExceptions([...splits.values()].map((s) => s.scriptlets)),
    noScriptletHosts: new Set([...splits.values()].flatMap((s) => [...s.noScriptletHosts])),
    genericHideHosts: new Set([...splits.values()].flatMap((s) => [...s.cosmetic.genericHideHosts])),
    redirects: new Set(),
  };

  // Pass 2: compile.
  const compiled: CompiledList[] = [];
  for (const [i, list] of lists.entries()) {
    const split = splits.get(list.id);
    if (!split) continue;
    try {
      compiled.push(await compile(list, i, split, firefoxTexts.get(list.id) ?? '', shared));
    } catch (err) {
      console.warn(`  ✗ ${list.name}: ${(err as Error).message} — not bundled`);
    }
  }
  await writeRedirects();
  const runners = await writeRunners();
  const tweaks = await writeTweaks(runners);

  // With --only, keep previously compiled lists that weren't rebuilt.
  const previous: CompiledList[] = only
    ? ((JSON.parse(await readFile(INDEX_FILE, 'utf8').catch(() => '{"lists":[]}')) as CompiledIndex).lists ?? [])
    : [];
  const merged = [...previous.filter((p) => !compiled.some((c) => c.id === p.id)), ...compiled];
  merged.sort((a, b) => CATALOG.findIndex((l) => l.id === a.id) - CATALOG.findIndex((l) => l.id === b.id));
  // The newest download, not the time of this run: compiling the same downloads
  // again gives the same files (reproducible builds for Firefox Add-ons review).
  const builtAt = Math.max(0, ...merged.map((l) => l.fetchedAt));
  const index: CompiledIndex = { builtAt, buildId: await buildId(), lists: merged };
  await writeFile(INDEX_FILE, `${JSON.stringify(index, null, 2)}\n`);

  const total = compiled.reduce((n, l) => n + l.networkRules, 0);
  const defaults = merged
    .filter((l) => CATALOG.find((c) => c.id === l.id)?.defaultEnabled)
    .reduce((n, l) => n + l.networkRules, 0);
  console.log(
    `Done: ${compiled.length}/${lists.length} lists, ${total.toLocaleString('en')} network rules` +
      ` (${defaults.toLocaleString('en')} enabled by default), ${shared.redirects.size} redirect resources in use,` +
      ` ${Object.keys(runners).length} scriptlet names, ${tweaks} filter tweaks. Build ${index.buildId}.`,
  );
  if (defaults > DEFAULT_RULE_BUDGET) {
    console.warn(`  ! default-enabled lists exceed the ${DEFAULT_RULE_BUDGET.toLocaleString('en')}-rule guaranteed quota`);
    process.exitCode = 1;
  }
  if (compiled.length < lists.length) process.exitCode = 1;
}

await main();
