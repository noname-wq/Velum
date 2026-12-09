import { describe, expect, it } from 'vitest';
import {
  collectScriptlet,
  emitScriptletFiles,
  emptyScriptletSet,
  mergeExceptions,
  type ScriptletSet,
} from '../scripts/lib/scriptlets';
import { toHidingCss } from '../scripts/lib/split';
import { parseHidingCss } from '../src/engine/cosmetic';
import {
  addHidingHit,
  addScriptletHit,
  hidingFilter,
  parseScriptletTable,
  scriptletCallsFor,
  scriptletFilter,
  scriptletHostKeys,
  sortHiding,
  type HidingHit,
  type ScriptletHit,
} from '../src/engine/page-activity-core';

const COSMETIC_RE = /^([^\s/|$#]*)(#@?#|#@?%#)(.*)$/;

function collect(lines: string[]): ScriptletSet {
  const set = emptyScriptletSet();
  for (const line of lines) {
    const [, domains = '', sep = '', body = ''] = COSMETIC_RE.exec(line)!;
    collectScriptlet(set, domains, sep, body, false);
  }
  return set;
}

/** Runs a generated file against a fake page and returns the window it modified. */
function runGenerated(code: string, hostname: string): Record<string, unknown> {
  const win: Record<string, unknown> = {};
  new Function('location', 'window', code)({ hostname }, win);
  return win;
}

describe('scriptlet tables', () => {
  const list = collect([
    'a.com,b.com##+js(set, velumA, true)',
    'a.com##+js(set, velumB, 1)',
    'x.*##+js(set, velumE, false)',
    '##+js(set, velumG, 2)',
  ]);
  const other = collect(['b.com#@#+js(set, velumA, true)', 'sub.a.com#@#+js()']);
  const files = emitScriptletFiles('ads-test', list, mergeExceptions([list, other])).files;
  const site = files.find((f) => !f.all)!;
  const generic = files.find((f) => f.all)!;

  it('reads the call table of a generated file without running it', () => {
    const table = parseScriptletTable(site.code)!;
    expect(table.calls).toHaveLength(3);
    expect(Object.keys(table.hosts).sort()).toEqual(['a.com', 'x.*']);
    expect(table.except['sub.a.com']).toEqual([-1]);
    expect(parseScriptletTable('var CALLS = [;\n')).toBeNull();
    expect(parseScriptletTable('console.log(1)')).toBeNull();
  });

  it('resolves the same calls the generated script runs', () => {
    const variables = (calls: ReturnType<typeof scriptletCallsFor>) => calls.map(({ call }) => call[1]).sort();
    for (const [host, expected] of [
      ['www.a.com', ['velumA', 'velumB']],
      ['sub.a.com', []],
      ['deep.sub.a.com', []],
      ['x.co.uk', ['velumE']],
      ['example.org', []],
    ] as const) {
      const calls = scriptletCallsFor(parseScriptletTable(site.code)!, host);
      expect(variables(calls)).toEqual(expected);
      // Scriptlets define non-enumerable properties: check each variable.
      const win = runGenerated(site.code, host);
      expect(['velumA', 'velumB', 'velumE'].filter((v) => v in win)).toEqual(expected);
    }
    const g = scriptletCallsFor(parseScriptletTable(generic.code)!, 'example.org');
    expect(g).toHaveLength(1);
    expect(g[0]!.host).toBeNull();
  });

  it('names the host each call is filed under', () => {
    const calls = scriptletCallsFor(parseScriptletTable(site.code)!, 'www.a.com');
    expect(calls.every((c) => c.host === 'a.com')).toBe(true);
    expect(scriptletFilter(['set', 'velumB', '1'], 'a.com')).toBe('a.com##+js(set, velumB, 1)');
    expect(scriptletFilter(['set', 'v', '2'], null)).toBe('##+js(set, v, 2)');
  });

  it('looks hosts up like the generated script', () => {
    expect(scriptletHostKeys('www.Example.co.uk.')).toEqual([
      'www.example.co.uk',
      'example.co.uk',
      'co.uk',
      'uk',
      'www.example.co.*',
      'www.example.*',
      'example.co.*',
      'example.*',
      'co.*',
    ]);
  });
});

describe('hiding rules', () => {
  it('reads selectors back from a compiled stylesheet', () => {
    const selectors = ['.ad', '[data-x="a,b"]', 'div > .promo', '#sponsor'];
    expect(parseHidingCss(toHidingCss(selectors, 3))).toEqual(selectors);
    expect(parseHidingCss('')).toEqual([]);
  });

  it('merges a rule across frames and orders by kind, then matches', () => {
    const hits = new Map<string, HidingHit>();
    addHidingHit(hits, { kind: 'generic', rulesetId: 'ads-x', selector: '.ad', filter: hidingFilter('.ad', null), count: 2 }, 'a.com');
    addHidingHit(hits, { kind: 'generic', rulesetId: 'ads-x', selector: '.ad', filter: '##.ad', count: 3 }, 'ads.net');
    addHidingHit(hits, { kind: 'generic', rulesetId: 'ads-x', selector: '.ad', filter: '##.ad', count: 1 }, 'a.com');
    addHidingHit(hits, { kind: 'generic', rulesetId: 'ads-x', selector: '.big', filter: '##.big', count: 9 }, 'a.com');
    addHidingHit(hits, { kind: 'specific', rulesetId: 'ads-x', selector: '.s', filter: hidingFilter('.s', 'a.com'), count: 1 }, 'a.com');
    addHidingHit(hits, { kind: 'user', selector: 'aside', filter: 'a.com##aside', count: 1 }, 'a.com');
    const sorted = sortHiding(hits.values());
    expect(sorted.map((h) => h.filter)).toEqual(['a.com##aside', 'a.com##.s', '##.big', '##.ad']);
    expect(sorted.at(-1)).toMatchObject({ count: 6, hosts: ['a.com', 'ads.net'] });
  });

  it('lists a scriptlet once per list and rule', () => {
    const hits = new Map<string, ScriptletHit>();
    const hit = { rulesetId: 'ads-x', name: 'set', args: ['v', '1'], filter: '##+js(set, v, 1)' };
    addScriptletHit(hits, hit, 'a.com');
    addScriptletHit(hits, hit, 'a.com');
    addScriptletHit(hits, hit, 'frame.net');
    addScriptletHit(hits, { ...hit, rulesetId: 'ads-y' }, 'a.com');
    expect([...hits.values()].map((h) => h.hosts)).toEqual([['a.com', 'frame.net'], ['a.com']]);
  });
});
