/**
 * Breakage regression suite: the pure part.
 *
 * The runner (`run.ts`) loads each site of `sites.json` in plain Chromium
 * (the reference) and with Velum at one or more levels, collects the signals
 * below for every load, and hands them to this module. A site whose
 * reference load fails is “unavailable” (down, changed or refusing automated
 * browsers): never Velum's fault. Otherwise every difference that points at
 * breakage becomes a finding; a finding must reproduce in every attempt to
 * count, since live sites change between two loads. Findings are then
 * compared with the stored baseline of known issues (`baseline.json`), so
 * only new ones are regressions.
 */
import { isMissingScriptError } from '../../src/engine/breakage-core';
import { siteOf } from '../../src/engine/dnr-match';

export type Mode = 'off' | 'balanced' | 'strict';
/** Modes that load Velum, in report order. */
export const VELUM_MODES = ['balanced', 'strict'] as const satisfies readonly Mode[];
export type VelumMode = (typeof VELUM_MODES)[number];

export const CATEGORIES = [
  'news',
  'video',
  'shopping',
  'social',
  'search',
  'reference',
  'banking',
  'travel',
  'government',
] as const;
export type Category = (typeof CATEGORIES)[number];

export interface SiteEntry {
  /** Stable id, used in the baseline and for screenshots (`[a-z0-9-]+`). */
  id: string;
  /** Public page loaded without signing in. */
  url: string;
  category: Category;
  /** ISO 3166 country code for regional sites; absent for global ones. */
  region?: string;
  /** Elements that must be visible when the page works (checked only where the reference shows them). */
  selectors?: string[];
  /** Other registrable domains the site serves its own resources from (`bbci.co.uk` for the BBC). */
  firstParty?: string[];
}

export interface SiteList {
  version: number;
  sites: SiteEntry[];
}

/** A request that failed, as the browser reported it. */
export interface FailedRequest {
  url: string;
  /** Playwright resource type (`script`, `xhr`, `fetch`, `document`, `stylesheet`, …). */
  type: string;
  /** Browser error text (`net::ERR_BLOCKED_BY_CLIENT` when an extension blocked it). */
  error: string;
}

/** What one page load looked like. */
export interface LoadSignals {
  url: string;
  /** Address after redirects. */
  finalUrl?: string;
  /** HTTP status of the main document. */
  status?: number;
  /** Navigation error (timeout, DNS, connection refused, …). */
  error?: string;
  loadMs: number;
  /** Length of the page's visible text (`document.body.innerText`). */
  textLength: number;
  /** Height of the laid-out page in CSS pixels: the document's, or that of the element the page scrolls in. */
  height: number;
  /** Whether each of the site's key selectors matched a visible element. */
  selectors: Record<string, boolean>;
  /** Uncaught exceptions as `name: message`. */
  pageErrors: string[];
  consoleErrors: number;
  requests: number;
  /** Requests that failed; blocked ones included. */
  failed: FailedRequest[];
  /** Screenshot file, relative to the report folder. */
  screenshot?: string;
}

export type FindingKind =
  | 'load-failed'
  | 'content-missing'
  | 'selector-missing'
  | 'layout-collapsed'
  | 'missing-script'
  | 'new-errors'
  | 'first-party-blocked'
  | 'first-party-failed';

/**
 * `broken`: the page visibly does not work (it did not load, its content or a
 * key element is gone). `suspect`: something Velum changed that may break a
 * feature (new script errors, first-party resources blocked or failing).
 */
export type Severity = 'broken' | 'suspect';

export interface Finding {
  kind: FindingKind;
  severity: Severity;
  /** Identifies the finding in the baseline: the kind, or `kind:selector`. */
  key: string;
  detail: string;
}

export type Verdict = 'ok' | 'suspect' | 'broken' | 'unavailable';

export interface ModeResult {
  mode: VelumMode;
  verdict: Verdict;
  findings: Finding[];
  /** The Velum load of the last attempt. */
  signals?: LoadSignals;
}

export interface SiteResult {
  site: SiteEntry;
  attempts: number;
  /** The reference load of the last attempt. */
  reference: LoadSignals;
  /** Why the site was not judged, when the reference failed. */
  unavailable?: string;
  modes: ModeResult[];
  /** Hints about the site list itself, such as a key selector the reference no longer shows. */
  notes: string[];
}

/** Below this much visible text a page counts as not loaded (search home pages have little more than 100). */
export const MIN_TEXT = 50;
/** Content is missing when Velum's load keeps less than this share of the reference text… */
export const TEXT_RATIO = 0.5;
/** …and loses at least this many characters. */
export const TEXT_LOSS = 500;
/** Layout collapsed: Velum's page is less than this share of the reference height. */
export const HEIGHT_RATIO = 0.5;
/** Pages shorter than this are not judged on height. */
export const MIN_HEIGHT = 1000;
/** Most URLs listed in one finding. */
const MAX_LISTED = 5;

/** Resource types whose loss can stop a page's own code or content. */
const ACTIVE_TYPES: ReadonlySet<string> = new Set(['document', 'script', 'xhr', 'fetch', 'websocket', 'stylesheet']);
export const BLOCKED_ERROR = 'net::ERR_BLOCKED_BY_CLIENT';
/** Failures that say nothing about breakage (navigations away, cancelled prefetches). */
const NOISE_ERRORS: ReadonlySet<string> = new Set(['net::ERR_ABORTED', 'NS_BINDING_ABORTED']);

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DOMAIN = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

/** Checks `sites.json`; returns the problems, empty when it is valid. */
export function validateSites(data: unknown): string[] {
  const problems: string[] = [];
  if (!isObject(data) || typeof data.version !== 'number' || !Array.isArray(data.sites)) {
    return ['expected { version: number, sites: [...] }'];
  }
  const seen = new Set<string>();
  data.sites.forEach((s: unknown, i) => {
    const at = isObject(s) && typeof s.id === 'string' ? s.id : `#${i}`;
    if (!isObject(s)) return problems.push(`${at}: not an object`);
    if (typeof s.id !== 'string' || !ID.test(s.id)) problems.push(`${at}: id must match ${ID}`);
    else if (seen.has(s.id)) problems.push(`${at}: duplicate id`);
    else seen.add(s.id);
    if (typeof s.url !== 'string' || !isHttpsUrl(s.url)) problems.push(`${at}: url must be an https address`);
    if (!CATEGORIES.includes(s.category as Category)) problems.push(`${at}: unknown category ${String(s.category)}`);
    if (s.region !== undefined && (typeof s.region !== 'string' || !/^[A-Z]{2}$/.test(s.region))) {
      problems.push(`${at}: region must be a two-letter country code`);
    }
    if (s.selectors !== undefined && !isStringArray(s.selectors)) problems.push(`${at}: selectors must be strings`);
    if (s.firstParty !== undefined && !(isStringArray(s.firstParty) && s.firstParty.every((d) => DOMAIN.test(d)))) {
      problems.push(`${at}: firstParty must be domain names`);
    }
    const known = ['id', 'url', 'category', 'region', 'selectors', 'firstParty'];
    for (const k of Object.keys(s)) if (!known.includes(k)) problems.push(`${at}: unknown field ${k}`);
    return undefined;
  });
  return problems;
}

/** Whether a request belongs to the site itself (same registrable domain, or one of `firstParty`). */
export function isFirstParty(site: Pick<SiteEntry, 'url' | 'firstParty'>, pageUrl: string, requestUrl: string): boolean {
  const req = hostOf(requestUrl);
  if (!req) return false;
  const reqSite = siteOf(req);
  const own = new Set([hostOf(site.url), hostOf(pageUrl)].filter((h): h is string => !!h).map(siteOf));
  for (const d of site.firstParty ?? []) own.add(d);
  return own.has(reqSite);
}

/** Error text with addresses and numbers replaced, so the same error matches across loads. */
export function normaliseError(message: string): string {
  return message
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>')
    .replace(/0x[0-9a-f]+/gi, '<n>')
    .replace(/\d+(?:\.\d+)?/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

/** Why a load does not count as a working page, or null when it does. */
export function loadProblem(s: LoadSignals): string | null {
  if (s.error) return s.error;
  if (s.status !== undefined && s.status >= 400) return `HTTP ${s.status}`;
  if (s.finalUrl && !/^https?:/.test(s.finalUrl)) return `ended on ${s.finalUrl}`;
  if (s.textLength < MIN_TEXT) return `only ${s.textLength} characters of text`;
  return null;
}

/** Address without query and fragment, to match the same resource across loads. */
const resourceKey = (url: string) => url.replace(/[?#].*$/, '');

/**
 * Findings of one Velum load against the reference load made at the same
 * time. The reference must have loaded (`loadProblem` null).
 */
export function compareLoads(site: SiteEntry, reference: LoadSignals, velum: LoadSignals): Finding[] {
  const problem = loadProblem(velum);
  if (problem) return [{ kind: 'load-failed', severity: 'broken', key: 'load-failed', detail: problem }];

  const findings: Finding[] = [];
  if (
    velum.textLength < reference.textLength * TEXT_RATIO &&
    reference.textLength - velum.textLength >= TEXT_LOSS
  ) {
    findings.push({
      kind: 'content-missing',
      severity: 'broken',
      key: 'content-missing',
      detail: `${velum.textLength} characters of text, ${reference.textLength} without Velum`,
    });
  }
  for (const sel of site.selectors ?? []) {
    if (reference.selectors[sel] && !velum.selectors[sel]) {
      findings.push({ kind: 'selector-missing', severity: 'broken', key: `selector-missing:${sel}`, detail: `${sel} is not visible` });
    }
  }
  if (reference.height >= MIN_HEIGHT && velum.height < reference.height * HEIGHT_RATIO) {
    findings.push({
      kind: 'layout-collapsed',
      severity: 'suspect',
      key: 'layout-collapsed',
      detail: `page is ${velum.height} px tall, ${reference.height} px without Velum`,
    });
  }

  const known = new Set(reference.pageErrors.map(normaliseError));
  const fresh = unique(velum.pageErrors.filter((e) => !known.has(normaliseError(e))), normaliseError);
  const missing = fresh.filter((e) => {
    const i = e.indexOf(': ');
    return i > 0 ? isMissingScriptError(e.slice(0, i), e.slice(i + 2)) : isMissingScriptError('', e);
  });
  const blocked = velum.failed.filter((r) => r.error === BLOCKED_ERROR);
  // A missing-script error counts as such only when Velum blocked an active resource.
  const scriptTrouble = missing.length > 0 && blocked.some((r) => ACTIVE_TYPES.has(r.type));
  if (scriptTrouble) {
    findings.push({ kind: 'missing-script', severity: 'suspect', key: 'missing-script', detail: listed(missing) });
  }
  const other = scriptTrouble ? fresh.filter((e) => !missing.includes(e)) : fresh;
  if (other.length) findings.push({ kind: 'new-errors', severity: 'suspect', key: 'new-errors', detail: listed(other) });

  const page = velum.finalUrl ?? velum.url;
  const ownBlocked = unique(
    blocked.filter((r) => ACTIVE_TYPES.has(r.type) && isFirstParty(site, page, r.url)).map((r) => `${r.type} ${resourceKey(r.url)}`),
  );
  if (ownBlocked.length) {
    findings.push({ kind: 'first-party-blocked', severity: 'suspect', key: 'first-party-blocked', detail: listed(ownBlocked) });
  }
  const refFailed = new Set(reference.failed.map((r) => resourceKey(r.url)));
  const ownFailed = unique(
    velum.failed
      .filter(
        (r) =>
          r.error !== BLOCKED_ERROR &&
          !NOISE_ERRORS.has(r.error) &&
          ACTIVE_TYPES.has(r.type) &&
          isFirstParty(site, page, r.url) &&
          !refFailed.has(resourceKey(r.url)),
      )
      .map((r) => `${r.type} ${resourceKey(r.url)} (${r.error})`),
  );
  if (ownFailed.length) {
    findings.push({ kind: 'first-party-failed', severity: 'suspect', key: 'first-party-failed', detail: listed(ownFailed) });
  }
  return findings;
}

/** Findings that every attempt produced; details come from the last attempt. */
export function reproducible(attempts: readonly Finding[][]): Finding[] {
  if (!attempts.length) return [];
  const last = attempts[attempts.length - 1]!;
  return last.filter((f) => attempts.every((a) => a.some((g) => g.key === f.key)));
}

export function verdictOf(findings: readonly Finding[]): Verdict {
  if (findings.some((f) => f.severity === 'broken')) return 'broken';
  return findings.length ? 'suspect' : 'ok';
}

/** Notes about the site entry, from a working reference load. */
export function siteNotes(site: SiteEntry, reference: LoadSignals): string[] {
  return (site.selectors ?? [])
    .filter((sel) => !reference.selectors[sel])
    .map((sel) => `key selector ${sel} is not visible even without Velum: the site changed, update sites.json`);
}

// ---------------------------------------------------------------- baseline

/** Known findings, accepted on purpose, per `siteId/mode`. */
export interface Baseline {
  version: 1;
  known: Record<string, string[]>;
}

export const baselineKey = (siteId: string, mode: VelumMode) => `${siteId}/${mode}`;

export function validateBaseline(data: unknown): Baseline | null {
  if (!isObject(data) || data.version !== 1 || !isObject(data.known)) return null;
  for (const v of Object.values(data.known)) if (!isStringArray(v)) return null;
  return { version: 1, known: data.known as Record<string, string[]> };
}

export interface Comparison {
  site: SiteEntry;
  mode: VelumMode;
  finding: Finding;
}

export interface BaselineDiff {
  /** Findings the baseline does not list. */
  regressions: Comparison[];
  /** Findings the baseline lists. */
  known: Comparison[];
  /** Baseline entries a judged site no longer shows. */
  fixed: { site: SiteEntry; mode: VelumMode; key: string }[];
}

export function diffBaseline(results: readonly SiteResult[], baseline: Baseline): BaselineDiff {
  const diff: BaselineDiff = { regressions: [], known: [], fixed: [] };
  for (const r of results) {
    for (const m of r.modes) {
      if (m.verdict === 'unavailable') continue;
      const accepted = new Set(baseline.known[baselineKey(r.site.id, m.mode)] ?? []);
      for (const finding of m.findings) {
        (accepted.has(finding.key) ? diff.known : diff.regressions).push({ site: r.site, mode: m.mode, finding });
      }
      const seen = new Set(m.findings.map((f) => f.key));
      for (const key of accepted) if (!seen.has(key)) diff.fixed.push({ site: r.site, mode: m.mode, key });
    }
  }
  return diff;
}

/**
 * The baseline after accepting this run: judged sites get exactly their
 * findings, unavailable sites and sites not in the run keep their entries.
 */
export function acceptRun(results: readonly SiteResult[], baseline: Baseline): Baseline {
  const known = { ...baseline.known };
  for (const r of results) {
    for (const m of r.modes) {
      if (m.verdict === 'unavailable') continue;
      const key = baselineKey(r.site.id, m.mode);
      const keys = [...new Set(m.findings.map((f) => f.key))].sort();
      if (keys.length) known[key] = keys;
      else delete known[key];
    }
  }
  return { version: 1, known: Object.fromEntries(Object.entries(known).sort(([a], [b]) => a.localeCompare(b))) };
}

/** The run fails on new findings that show a broken page. */
export const failsRun = (diff: BaselineDiff) => diff.regressions.some((c) => c.finding.severity === 'broken');

// ------------------------------------------------------------------ report

export interface RunInfo {
  startedAt: string;
  durationMs: number;
  modes: VelumMode[];
  attempts: number;
  browser: string;
  listVersion: number;
}

export function summarise(results: readonly SiteResult[]) {
  const counts: Record<VelumMode, Record<Verdict, number>> = {
    balanced: { ok: 0, suspect: 0, broken: 0, unavailable: 0 },
    strict: { ok: 0, suspect: 0, broken: 0, unavailable: 0 },
  };
  for (const r of results) for (const m of r.modes) counts[m.mode][m.verdict]++;
  return counts;
}

const VERDICT_LABEL: Record<Verdict, string> = {
  ok: 'OK',
  suspect: 'Suspect',
  broken: 'Broken',
  unavailable: 'Unavailable',
};

function statusOf(c: Comparison, diff: BaselineDiff) {
  return diff.known.includes(c) ? 'known' : 'new';
}

export function markdownReport(results: readonly SiteResult[], diff: BaselineDiff, info: RunInfo): string {
  const counts = summarise(results);
  const lines: string[] = [
    '# Velum breakage report',
    '',
    `${info.startedAt} · ${results.length} sites · sites.json v${info.listVersion} · ${info.browser} · ` +
      `${info.attempts} attempt(s) · ${Math.round(info.durationMs / 1000)} s`,
    '',
    '| Level | OK | Suspect | Broken | Unavailable |',
    '| --- | ---: | ---: | ---: | ---: |',
    ...info.modes.map(
      (m) => `| ${cap(m)} | ${counts[m].ok} | ${counts[m].suspect} | ${counts[m].broken} | ${counts[m].unavailable} |`,
    ),
    '',
    `**${diff.regressions.length} new finding(s)** (${diff.regressions.filter((c) => c.finding.severity === 'broken').length} broken), ` +
      `${diff.known.length} known, ${diff.fixed.length} fixed since the baseline.`,
    '',
  ];
  if (diff.regressions.length) {
    lines.push('## New findings', '', '| Site | Level | Severity | Finding | Detail |', '| --- | --- | --- | --- | --- |');
    for (const c of diff.regressions) {
      lines.push(`| ${c.site.id} | ${cap(c.mode)} | ${c.finding.severity} | ${c.finding.kind} | ${mdCell(c.finding.detail)} |`);
    }
    lines.push('');
  }
  if (diff.fixed.length) {
    lines.push('## Fixed since the baseline', '');
    for (const f of diff.fixed) lines.push(`- ${f.site.id} (${cap(f.mode)}): ${f.key}`);
    lines.push('');
  }
  lines.push('## Sites', '', `| Site | Category | ${info.modes.map(cap).join(' | ')} | Notes |`, `| --- | --- | ${info.modes.map(() => '---').join(' | ')} | --- |`);
  for (const r of results) {
    const cells = info.modes.map((mode) => {
      const m = r.modes.find((x) => x.mode === mode);
      if (!m) return '–';
      const keys = m.findings.map((f) => f.kind).join(', ');
      return VERDICT_LABEL[m.verdict] + (keys ? ` (${keys})` : '');
    });
    const notes = [r.unavailable ? `reference: ${r.unavailable}` : '', ...r.notes].filter(Boolean).join('; ');
    lines.push(`| ${r.site.id} | ${r.site.category}${r.site.region ? ` · ${r.site.region}` : ''} | ${cells.join(' | ')} | ${mdCell(notes)} |`);
  }
  lines.push('');
  return lines.join('\n');
}

export function htmlReport(results: readonly SiteResult[], diff: BaselineDiff, info: RunInfo): string {
  const counts = summarise(results);
  const all = [...diff.regressions, ...diff.known];
  const siteSections = results
    .map((r) => {
      const rows = r.modes
        .flatMap((m) =>
          m.findings.map((f) => {
            const c = all.find((x) => x.site === r.site && x.mode === m.mode && x.finding === f);
            const status = c ? statusOf(c, diff) : 'new';
            return `<tr class="${status}"><td>${cap(m.mode)}</td><td><span class="sev ${f.severity}">${f.severity}</span></td><td>${esc(f.kind)}</td><td>${status}</td><td>${esc(f.detail)}</td></tr>`;
          }),
        )
        .join('');
      const shots = [
        { label: 'Without Velum', signals: r.reference },
        ...r.modes.map((m) => ({ label: `${cap(m.mode)}: ${VERDICT_LABEL[m.verdict]}`, signals: m.signals })),
      ]
        .map(({ label, signals }) => {
          const meta = signals
            ? `${signals.textLength} chars · ${signals.height} px · ${signals.pageErrors.length} errors · ` +
              `${signals.failed.filter((f) => f.error === BLOCKED_ERROR).length} blocked · ${(signals.loadMs / 1000).toFixed(1)} s`
            : '';
          const img = signals?.screenshot
            ? `<a href="${esc(signals.screenshot)}"><img loading="lazy" src="${esc(signals.screenshot)}" alt="${esc(label)}"></a>`
            : '<div class="noshot">no screenshot</div>';
          return `<figure>${img}<figcaption><b>${esc(label)}</b><br>${esc(meta)}</figcaption></figure>`;
        })
        .join('');
      const verdicts = r.modes.map((m) => `<span class="v ${m.verdict}">${cap(m.mode)}: ${VERDICT_LABEL[m.verdict]}</span>`).join(' ');
      const notes = [r.unavailable ? `Reference load failed: ${r.unavailable}` : '', ...r.notes]
        .filter(Boolean)
        .map((n) => `<p class="note">${esc(n)}</p>`)
        .join('');
      return `<section id="${esc(r.site.id)}"><h2>${esc(r.site.id)} <small>${esc(r.site.category)}${r.site.region ? ` · ${esc(r.site.region)}` : ''} · <a href="${esc(r.site.url)}">${esc(r.site.url)}</a></small></h2>
<p>${verdicts}</p>${notes}${rows ? `<table><thead><tr><th>Level</th><th>Severity</th><th>Finding</th><th>Status</th><th>Detail</th></tr></thead><tbody>${rows}</tbody></table>` : ''}
<div class="shots">${shots}</div></section>`;
    })
    .join('\n');
  const summaryRows = info.modes
    .map((m) => `<tr><td>${cap(m)}</td><td>${counts[m].ok}</td><td>${counts[m].suspect}</td><td>${counts[m].broken}</td><td>${counts[m].unavailable}</td></tr>`)
    .join('');
  const index = results
    .map((r) => `<a href="#${esc(r.site.id)}">${esc(r.site.id)}</a> ${r.modes.map((m) => `<span class="dot ${m.verdict}" title="${cap(m.mode)}: ${VERDICT_LABEL[m.verdict]}"></span>`).join('')}`)
    .join(' · ');
  const fixed = diff.fixed.length
    ? `<h2>Fixed since the baseline</h2><ul>${diff.fixed.map((f) => `<li>${esc(f.site.id)} (${cap(f.mode)}): ${esc(f.key)}</li>`).join('')}</ul>`
    : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Velum breakage report</title>
<style>
:root { --bg: #fff; --fg: #1d1d1f; --muted: #6e6e73; --line: #e5e5ea; --ok: #1a7f37; --suspect: #9a6700; --broken: #cf222e; --unavailable: #6e6e73; }
@media (prefers-color-scheme: dark) { :root { --bg: #161618; --fg: #f2f2f7; --muted: #a1a1a6; --line: #2c2c2e; --ok: #3fb950; --suspect: #d29922; --broken: #f85149; } }
body { margin: 0 auto; max-width: 1400px; padding: 16px; font: 14px/1.5 system-ui, sans-serif; background: var(--bg); color: var(--fg); }
h1 { margin: 0 0 4px; } h2 { margin: 32px 0 4px; font-size: 18px; } h2 small { font-weight: normal; color: var(--muted); font-size: 13px; }
table { border-collapse: collapse; margin: 8px 0; } td, th { border-bottom: 1px solid var(--line); padding: 4px 10px; text-align: left; vertical-align: top; }
tr.known { color: var(--muted); }
.meta, .note { color: var(--muted); } a { color: inherit; }
.sev, .v { font-weight: 600; } .ok { color: var(--ok); } .suspect { color: var(--suspect); } .broken { color: var(--broken); } .unavailable { color: var(--unavailable); }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: currentColor; margin-left: 2px; }
.shots { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 12px; }
figure { margin: 0; } figure img { width: 100%; border: 1px solid var(--line); border-radius: 6px; display: block; }
.noshot { height: 160px; border: 1px dashed var(--line); border-radius: 6px; display: grid; place-items: center; color: var(--muted); }
figcaption { font-size: 12px; color: var(--muted); margin-top: 4px; } figcaption b { color: var(--fg); }
.index { line-height: 2; }
</style></head><body>
<h1>Velum breakage report</h1>
<p class="meta">${esc(info.startedAt)} · ${results.length} sites · sites.json v${info.listVersion} · ${esc(info.browser)} · ${info.attempts} attempt(s) · ${Math.round(info.durationMs / 1000)} s</p>
<table><thead><tr><th>Level</th><th>OK</th><th>Suspect</th><th>Broken</th><th>Unavailable</th></tr></thead><tbody>${summaryRows}</tbody></table>
<p><b>${diff.regressions.length} new finding(s)</b> (${diff.regressions.filter((c) => c.finding.severity === 'broken').length} broken), ${diff.known.length} known, ${diff.fixed.length} fixed since the baseline.
“Unavailable” sites did not load even without Velum and say nothing about Velum.</p>
<p class="index">${index}</p>
${fixed}
${siteSections}
</body></html>
`;
}

// ----------------------------------------------------------------- helpers

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length > 0);
}

function isHttpsUrl(s: string): boolean {
  try {
    return new URL(s).protocol === 'https:';
  } catch {
    return false;
  }
}

function hostOf(url: string): string | null {
  try {
    const u = new URL(url);
    return /^(https?|wss?):$/.test(u.protocol) ? u.hostname : null;
  } catch {
    return null;
  }
}

function unique<T>(items: T[], key: (t: T) => unknown = (t) => t): T[] {
  const seen = new Set<unknown>();
  return items.filter((t) => {
    const k = key(t);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function listed(items: string[]): string {
  const shown = items.slice(0, MAX_LISTED).map((s) => (s.length > 160 ? `${s.slice(0, 157)}…` : s));
  return shown.join('; ') + (items.length > MAX_LISTED ? `; and ${items.length - MAX_LISTED} more` : '');
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const mdCell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
