import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  acceptRun,
  BLOCKED_ERROR,
  compareLoads,
  diffBaseline,
  failsRun,
  htmlReport,
  isFirstParty,
  loadProblem,
  markdownReport,
  normaliseError,
  reproducible,
  siteNotes,
  validateBaseline,
  validateSites,
  verdictOf,
  type Baseline,
  type LoadSignals,
  type SiteEntry,
  type SiteResult,
} from './breakage/suite-core';

const SITE: SiteEntry = { id: 'news', url: 'https://www.news.example/', category: 'news', selectors: ['#main'], firstParty: ['newscdn.example'] };

function load(over: Partial<LoadSignals> = {}): LoadSignals {
  return {
    url: SITE.url,
    finalUrl: SITE.url,
    status: 200,
    loadMs: 1000,
    textLength: 5000,
    height: 4000,
    selectors: { '#main': true },
    pageErrors: [],
    consoleErrors: 0,
    requests: 50,
    failed: [],
    ...over,
  };
}

describe('sites.json', () => {
  it('the curated list is valid and covers every kind of site', () => {
    const data = JSON.parse(readFileSync('tests/breakage/sites.json', 'utf8'));
    expect(validateSites(data)).toEqual([]);
    const cats = new Set(data.sites.map((s: SiteEntry) => s.category));
    for (const c of ['news', 'video', 'shopping', 'social', 'search', 'banking']) expect(cats).toContain(c);
    expect(data.sites.filter((s: SiteEntry) => s.region === 'UA').length).toBeGreaterThanOrEqual(5);
  });

  it('rejects malformed entries', () => {
    expect(validateSites({ sites: [] })).toHaveLength(1);
    const problems = validateSites({
      version: 1,
      sites: [
        { id: 'a', url: 'https://a.example/', category: 'news' },
        { id: 'a', url: 'http://b.example/', category: 'blogs', region: 'ukraine', extra: 1 },
        { id: 'Bad Id', url: 'https://c.example/', category: 'news', firstParty: ['not a domain'], selectors: [''] },
      ],
    });
    expect(problems).toEqual([
      'a: duplicate id',
      'a: url must be an https address',
      'a: unknown category blogs',
      'a: region must be a two-letter country code',
      'a: unknown field extra',
      expect.stringMatching(/^Bad Id: id must match/),
      'Bad Id: selectors must be strings',
      'Bad Id: firstParty must be domain names',
    ]);
  });
});

describe('first party', () => {
  it('counts the site, its redirect target and declared domains', () => {
    expect(isFirstParty(SITE, SITE.url, 'https://static.news.example/app.js')).toBe(true);
    expect(isFirstParty(SITE, SITE.url, 'https://img.newscdn.example/a.png')).toBe(true);
    expect(isFirstParty(SITE, 'https://www.news.example.co.uk/', 'https://api.news.example.co.uk/x')).toBe(true);
    expect(isFirstParty(SITE, SITE.url, 'https://ads.tracker.example/t.js')).toBe(false);
    expect(isFirstParty(SITE, SITE.url, 'data:text/plain,x')).toBe(false);
  });
});

describe('loads', () => {
  it('names why a load does not count', () => {
    expect(loadProblem(load())).toBeNull();
    expect(loadProblem(load({ error: 'net::ERR_NAME_NOT_RESOLVED' }))).toBe('net::ERR_NAME_NOT_RESOLVED');
    expect(loadProblem(load({ status: 403 }))).toBe('HTTP 403');
    expect(loadProblem(load({ finalUrl: 'chrome-extension://x/warning.html' }))).toMatch(/^ended on/);
    expect(loadProblem(load({ textLength: 40 }))).toMatch(/40 characters/);
  });

  it('normalises error messages across loads', () => {
    expect(normaliseError('TypeError: Cannot read properties of undefined (reading 12) at https://a.example/x.js?v=3:4:5')).toBe(
      'TypeError: Cannot read properties of undefined (reading <n>) at <url>',
    );
  });
});

describe('compareLoads', () => {
  it('finds nothing when Velum only removed ads', () => {
    const velum = load({
      textLength: 4600,
      height: 3800,
      failed: [{ url: 'https://ads.tracker.example/ad.js', type: 'script', error: BLOCKED_ERROR }],
    });
    expect(compareLoads(SITE, load(), velum)).toEqual([]);
  });

  it('reports a page that does not load with Velum', () => {
    expect(compareLoads(SITE, load(), load({ error: BLOCKED_ERROR }))).toEqual([
      { kind: 'load-failed', severity: 'broken', key: 'load-failed', detail: BLOCKED_ERROR },
    ]);
  });

  it('reports missing content, key elements and a collapsed layout', () => {
    const findings = compareLoads(SITE, load(), load({ textLength: 900, height: 1200, selectors: { '#main': false } }));
    expect(findings.map((f) => [f.key, f.severity])).toEqual([
      ['content-missing', 'broken'],
      ['selector-missing:#main', 'broken'],
      ['layout-collapsed', 'suspect'],
    ]);
  });

  it('ignores small text changes and short pages', () => {
    const ref = load({ textLength: 800, height: 600 });
    expect(compareLoads(SITE, ref, load({ textLength: 350, height: 200 }))).toEqual([]);
  });

  it('separates missing-script errors from other new errors and ignores errors the reference had', () => {
    const ref = load({ pageErrors: ['TypeError: x is null at line 3'] });
    const velum = load({
      pageErrors: ['TypeError: x is null at line 7', 'ReferenceError: googletag is not defined', 'Error: boom'],
      failed: [{ url: 'https://ads.tracker.example/gpt.js', type: 'script', error: BLOCKED_ERROR }],
    });
    const findings = compareLoads(SITE, ref, velum);
    expect(findings.map((f) => [f.kind, f.detail])).toEqual([
      ['missing-script', 'ReferenceError: googletag is not defined'],
      ['new-errors', 'Error: boom'],
    ]);
  });

  it('treats missing-script errors as ordinary errors when nothing active was blocked', () => {
    const velum = load({ pageErrors: ['ReferenceError: foo is not defined'] });
    expect(compareLoads(SITE, load(), velum).map((f) => f.kind)).toEqual(['new-errors']);
  });

  it('reports blocked and failing first-party resources', () => {
    const ref = load({ failed: [{ url: 'https://www.news.example/broken.js', type: 'script', error: 'net::ERR_FAILED' }] });
    const velum = load({
      failed: [
        { url: 'https://www.news.example/ads/loader.js?v=1', type: 'script', error: BLOCKED_ERROR },
        { url: 'https://www.news.example/ads/loader.js?v=2', type: 'script', error: BLOCKED_ERROR },
        { url: 'https://www.news.example/pixel.gif', type: 'image', error: BLOCKED_ERROR },
        { url: 'https://api.newscdn.example/feed', type: 'fetch', error: 'net::ERR_CONNECTION_RESET' },
        { url: 'https://www.news.example/broken.js', type: 'script', error: 'net::ERR_FAILED' },
        { url: 'https://www.news.example/prefetch', type: 'fetch', error: 'net::ERR_ABORTED' },
      ],
    });
    expect(compareLoads(SITE, ref, velum).map((f) => [f.kind, f.detail])).toEqual([
      ['first-party-blocked', 'script https://www.news.example/ads/loader.js'],
      ['first-party-failed', 'fetch https://api.newscdn.example/feed (net::ERR_CONNECTION_RESET)'],
    ]);
  });
});

describe('attempts and verdicts', () => {
  const f = (key: string, severity: 'broken' | 'suspect' = 'suspect') => ({ kind: 'new-errors' as const, severity, key, detail: key });

  it('keeps only findings every attempt produced', () => {
    expect(reproducible([[f('a'), f('b')], [f('b'), f('c')]])).toEqual([f('b')]);
    expect(reproducible([])).toEqual([]);
  });

  it('derives the verdict from the worst finding', () => {
    expect(verdictOf([])).toBe('ok');
    expect(verdictOf([f('a')])).toBe('suspect');
    expect(verdictOf([f('a'), f('b', 'broken')])).toBe('broken');
  });

  it('notes key selectors the site no longer shows', () => {
    expect(siteNotes(SITE, load({ selectors: { '#main': false } }))).toEqual([expect.stringContaining('#main')]);
    expect(siteNotes(SITE, load())).toEqual([]);
  });
});

describe('baseline', () => {
  const other: SiteEntry = { id: 'shop', url: 'https://shop.example/', category: 'shopping' };
  const results: SiteResult[] = [
    {
      site: SITE,
      attempts: 2,
      reference: load(),
      notes: [],
      modes: [
        {
          mode: 'balanced',
          verdict: 'broken',
          findings: [
            { kind: 'content-missing', severity: 'broken', key: 'content-missing', detail: '' },
            { kind: 'new-errors', severity: 'suspect', key: 'new-errors', detail: '' },
          ],
        },
        { mode: 'strict', verdict: 'ok', findings: [] },
      ],
    },
    { site: other, attempts: 2, reference: load({ error: 'timeout' }), unavailable: 'timeout', notes: [], modes: [{ mode: 'balanced', verdict: 'unavailable', findings: [] }] },
  ];
  const baseline: Baseline = {
    version: 1,
    known: { 'news/balanced': ['new-errors'], 'news/strict': ['first-party-blocked'], 'shop/balanced': ['missing-script'] },
  };

  it('splits findings into regressions, known issues and fixed entries', () => {
    const diff = diffBaseline(results, baseline);
    expect(diff.regressions.map((c) => `${c.site.id}/${c.mode} ${c.finding.key}`)).toEqual(['news/balanced content-missing']);
    expect(diff.known.map((c) => c.finding.key)).toEqual(['new-errors']);
    // The unavailable site was not judged, so its known issue is neither fixed nor seen.
    expect(diff.fixed.map((f) => `${f.site.id}/${f.mode} ${f.key}`)).toEqual(['news/strict first-party-blocked']);
    expect(failsRun(diff)).toBe(true);
    expect(failsRun(diffBaseline(results, acceptRun(results, baseline)))).toBe(false);
  });

  it('accepts a run: judged sites take their findings, others keep theirs', () => {
    expect(acceptRun(results, baseline)).toEqual({
      version: 1,
      known: { 'news/balanced': ['content-missing', 'new-errors'], 'shop/balanced': ['missing-script'] },
    });
  });

  it('validates the stored baseline', () => {
    expect(validateBaseline(JSON.parse(readFileSync('tests/breakage/baseline.json', 'utf8')))).not.toBeNull();
    expect(validateBaseline({ version: 2, known: {} })).toBeNull();
    expect(validateBaseline({ version: 1, known: { a: [1] } })).toBeNull();
  });

  it('writes readable reports that escape page text', () => {
    const evil = { ...results[0]!, site: { ...SITE, id: 'x' }, notes: ['<script>alert(1)</script>'] };
    const diff = diffBaseline([evil], baseline);
    const info = { startedAt: '2026-12-10T00:00:00Z', durationMs: 5000, modes: ['balanced', 'strict'] as const, attempts: 2, browser: 'Chromium', listVersion: 1 };
    const html = htmlReport([evil], diff, { ...info, modes: [...info.modes] });
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('&lt;script&gt;');
    const md = markdownReport([evil], diff, { ...info, modes: [...info.modes] });
    expect(md).toContain('| Balanced | 0 | 0 | 1 | 0 |');
    expect(md).toContain('**2 new finding(s)** (1 broken)');
  });
});
