/**
 * Breakage regression suite: loads the sites of `sites.json` without Velum
 * (the reference) and with Velum, compares each pair, checks the findings
 * against `baseline.json` and writes a report to `breakage-report/`.
 *
 *   npm run build && npm run test:breakage -- [options]
 *
 * Needs network access; never part of `npm test` or `npm run test:e2e`.
 * Options:
 *   --sites a,b         only these site ids
 *   --category news     only this category (repeatable as a,b)
 *   --strict            also load every site at the Strict level
 *   --attempts N        attempts a finding must reproduce in (default 2)
 *   --concurrency N     sites loaded at once (default 4)
 *   --timeout MS        navigation timeout (default 30000)
 *   --update-baseline   accept this run's findings as the new baseline
 *   --headed            show the browsers
 *   --out DIR           report folder (default breakage-report)
 *   --extension DIR     Velum build to load (default .output/chrome-mv3)
 * Exit code 1 when a site is newly broken (a `broken` finding not in the baseline).
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { BrowserContext } from '@playwright/test';
import { EXTENSION, launch, loadSite } from './collect';
import {
  acceptRun,
  compareLoads,
  diffBaseline,
  failsRun,
  htmlReport,
  loadProblem,
  markdownReport,
  reproducible,
  siteNotes,
  summarise,
  validateBaseline,
  validateSites,
  verdictOf,
  type Baseline,
  type Finding,
  type LoadSignals,
  type ModeResult,
  type RunInfo,
  type SiteEntry,
  type SiteList,
  type SiteResult,
  type VelumMode,
} from './suite-core';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const SITES_FILE = path.join(HERE, 'sites.json');
const BASELINE_FILE = path.join(HERE, 'baseline.json');

const { values: opt } = parseArgs({
  options: {
    sites: { type: 'string' },
    category: { type: 'string' },
    strict: { type: 'boolean', default: false },
    attempts: { type: 'string', default: '2' },
    concurrency: { type: 'string', default: '4' },
    timeout: { type: 'string', default: '30000' },
    'update-baseline': { type: 'boolean', default: false },
    headed: { type: 'boolean', default: false },
    out: { type: 'string', default: 'breakage-report' },
    extension: { type: 'string', default: EXTENSION },
  },
});

const attempts = Math.max(1, Number(opt.attempts) || 2);
const concurrency = Math.max(1, Number(opt.concurrency) || 4);
const timeout = Math.max(5_000, Number(opt.timeout) || 30_000);
const modes: VelumMode[] = opt.strict ? ['balanced', 'strict'] : ['balanced'];
const outDir = path.resolve(opt.out!);
const extensionPath = path.resolve(opt.extension!);

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

const listData: unknown = JSON.parse(readFileSync(SITES_FILE, 'utf8'));
const problems = validateSites(listData);
if (problems.length) fail(`sites.json is invalid:\n  ${problems.join('\n  ')}`);
const list = listData as SiteList;
const baseline: Baseline = existsSync(BASELINE_FILE)
  ? (validateBaseline(JSON.parse(readFileSync(BASELINE_FILE, 'utf8'))) ?? fail('baseline.json is invalid'))
  : { version: 1, known: {} };
if (!existsSync(path.join(extensionPath, 'manifest.json'))) fail(`No Velum build in ${extensionPath}: run \`npm run build\` first.`);

const onlyIds = opt.sites?.split(',').map((s) => s.trim()).filter(Boolean);
const onlyCats = opt.category?.split(',').map((s) => s.trim()).filter(Boolean);
const sites = list.sites.filter((s) => (!onlyIds || onlyIds.includes(s.id)) && (!onlyCats || onlyCats.includes(s.category)));
const unknown = onlyIds?.filter((id) => !list.sites.some((s) => s.id === id)) ?? [];
if (unknown.length) fail(`Unknown site id(s): ${unknown.join(', ')}`);
if (!sites.length) fail('No sites selected.');

rmSync(outDir, { recursive: true, force: true });
const shotsDir = path.join(outDir, 'screenshots');
mkdirSync(shotsDir, { recursive: true });

const started = Date.now();
const headless = !opt.headed;
console.log(`Breakage suite: ${sites.length} site(s), levels ${modes.join(', ')}, ${attempts} attempt(s), ${concurrency} at once`);

const contexts: { off: BrowserContext } & Partial<Record<VelumMode, BrowserContext>> = {
  off: await launch('off', { headless }),
};
for (const m of modes) contexts[m] = await launch(m, { headless, extensionPath });
const browser = `Chromium ${contexts.off.browser()?.version() ?? ''}`.trim();

/** One attempt: the reference and every Velum level, loaded at the same time. */
async function attempt(site: SiteEntry) {
  // Every attempt overwrites the screenshots, so the report shows the last one.
  const shot = (mode: string) => ({ dir: shotsDir, file: `${site.id}-${mode}.png` });
  const load = (mode: 'off' | VelumMode) =>
    loadSite(contexts[mode]!, site, { timeout, screenshot: shot(mode) }).catch(
      (e): LoadSignals => ({
        url: site.url,
        error: `runner error: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`,
        loadMs: 0,
        textLength: 0,
        height: 0,
        selectors: {},
        pageErrors: [],
        consoleErrors: 0,
        requests: 0,
        failed: [],
      }),
    );
  const [reference, ...velum] = await Promise.all([load('off'), ...modes.map(load)]);
  return { reference: reference!, velum: velum as LoadSignals[] };
}

async function runSite(site: SiteEntry): Promise<SiteResult> {
  const history: Finding[][][] = modes.map(() => []);
  let reference: LoadSignals | undefined;
  let velum: LoadSignals[] = [];
  let tries = 0;
  // Retry until the reference loads and every finding has been seen `attempts` times,
  // or the attempts run out. A clean pair ends the site early.
  for (let i = 0; i < attempts; i++) {
    tries = i + 1;
    ({ reference, velum } = await attempt(site));
    if (loadProblem(reference)) continue;
    modes.forEach((_, m) => history[m]!.push(compareLoads(site, reference!, velum[m]!)));
    const clean = history.every((h) => h[h.length - 1]!.length === 0);
    if (clean) break;
  }
  const unavailable = reference && loadProblem(reference);
  const modeResults: ModeResult[] = modes.map((mode, m) => {
    // Only attempts with a working reference were judged; a finding must show in all of them.
    const judged = history[m]!;
    if (unavailable || !judged.length) return { mode, verdict: 'unavailable', findings: [], signals: velum[m] };
    const findings = reproducible(judged);
    return { mode, verdict: verdictOf(findings), findings, signals: velum[m] };
  });
  return {
    site,
    attempts: tries,
    reference: reference!,
    ...(unavailable ? { unavailable } : {}),
    modes: modeResults,
    notes: unavailable ? [] : siteNotes(site, reference!),
  };
}

const results: SiteResult[] = new Array(sites.length);
let next = 0;
let done = 0;
async function worker() {
  while (next < sites.length) {
    const i = next++;
    const site = sites[i]!;
    const r = await runSite(site);
    results[i] = r;
    done++;
    const verdicts = r.modes.map((m) => `${m.mode}=${m.verdict}`).join(' ');
    const why = r.unavailable ? ` (reference: ${r.unavailable})` : r.modes.flatMap((m) => m.findings.map((f) => f.kind)).join(', ');
    console.log(`[${String(done).padStart(2)}/${sites.length}] ${site.id.padEnd(22)} ${verdicts}${why ? `  ${why}` : ''}`);
  }
}
try {
  await Promise.all(Array.from({ length: Math.min(concurrency, sites.length) }, worker));
} finally {
  await Promise.all(Object.values(contexts).map((c) => c?.close().catch(() => {})));
}

const diff = diffBaseline(results, baseline);
const info: RunInfo = {
  startedAt: new Date(started).toISOString(),
  durationMs: Date.now() - started,
  modes,
  attempts,
  browser,
  listVersion: list.version,
};
writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ info, results, diff: summaryOf(diff) }, null, 2));
writeFileSync(path.join(outDir, 'report.md'), markdownReport(results, diff, info));
writeFileSync(path.join(outDir, 'report.html'), htmlReport(results, diff, info));

function summaryOf(d: typeof diff) {
  const flat = (c: (typeof d.regressions)[number]) => ({ site: c.site.id, mode: c.mode, ...c.finding });
  return { regressions: d.regressions.map(flat), known: d.known.map(flat), fixed: d.fixed.map((f) => ({ site: f.site.id, mode: f.mode, key: f.key })) };
}

const counts = summarise(results);
console.log('');
for (const m of modes) {
  const c = counts[m];
  console.log(`${m.padEnd(9)} ok ${c.ok} · suspect ${c.suspect} · broken ${c.broken} · unavailable ${c.unavailable}`);
}
console.log(`${diff.regressions.length} new finding(s), ${diff.known.length} known, ${diff.fixed.length} fixed since the baseline`);
for (const c of diff.regressions) console.log(`  new ${c.finding.severity.padEnd(7)} ${c.site.id}/${c.mode} ${c.finding.kind}: ${c.finding.detail}`);
console.log(`Report: ${path.relative(process.cwd(), path.join(outDir, 'report.html'))}`);

if (opt['update-baseline']) {
  writeFileSync(BASELINE_FILE, `${JSON.stringify(acceptRun(results, baseline), null, 2)}\n`);
  console.log(`Baseline updated: ${path.relative(process.cwd(), BASELINE_FILE)}`);
} else if (failsRun(diff)) {
  process.exitCode = 1;
}
