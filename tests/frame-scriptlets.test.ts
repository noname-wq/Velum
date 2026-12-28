/** uBlock Origin's `host>>##+js(…)`: scriptlets for every frame inside a site, whatever the frame's own address. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  collectScriptlet,
  emitRunners,
  emitScriptletFiles,
  emptyScriptletSet,
  mergeExceptions,
  type ScriptletSet,
} from '../scripts/lib/scriptlets';
import { isSupportedProcedural, isValidSelector, splitList } from '../scripts/lib/split';
import { diffScriptlets, readSnapshot } from '../scripts/lib/update-diff';
import type { CompiledIndex } from '../src/lists/compiled';
import { framePlace, scriptletFrame, type FrameNode } from '../src/engine/host-patterns';
import { scriptletCallsFor, scriptletFilter, type ScriptletTable } from '../src/engine/page-activity-core';
import { handOver, RUN_FILE, RUN_KEY, RUNNER_GLOBAL } from '../src/engine/scriptlet-runner';
import { compiledFrom, MINE, parseFilters, userFrameCalls, userRulesetId, userScriptletCalls, userView } from '../src/engine/user-filters-core';

const FILTER_RE = /^([^\s/|$#]*)(#@?#|#@?%#)(.*)$/;

function collect(lines: string[]): ScriptletSet {
  const set = emptyScriptletSet();
  for (const line of lines) {
    const [, domains = '', sep = '', body = ''] = FILTER_RE.exec(line)!;
    collectScriptlet(set, domains, sep, body, false);
  }
  return set;
}

const emit = (set: ScriptletSet, others: ScriptletSet[] = [], sites: Parameters<typeof emitScriptletFiles>[3] = {}) =>
  emitScriptletFiles('ads-test', set, mergeExceptions([set, ...others]), sites);

/** The first argument of each call a list's table runs in a frame of `host` inside a page of `site`. */
const inFrame = (table: ScriptletTable | null, host: string, site: string | null) =>
  scriptletCallsFor(table!, host, site).map(({ call }) => call[1]);

describe('compiling filters for the frames inside a site', () => {
  it('keeps them apart from those for the site itself', () => {
    const set = collect(['a.com>>,b.*>>,plain.com,~chat.com##+js(set, v, 1)', 'bad_host>>##+js(set, w, 1)', '>>##+js(set, w, 1)']);
    const key = '["ubo-set","v","1"]';
    expect(Object.fromEntries(set.frames)).toEqual({ 'a.com>>': new Set([key]), 'b.*>>': new Set([key]) });
    expect([...set.specific.keys()]).toEqual(['plain.com']);
    expect(set.exceptions.get('chat.com')).toEqual(new Set([key]));
    expect(set.skipped).toEqual({ unsupported: 0, untrusted: 0, invalid: 2 });

    const index = emit(set);
    expect(index.files.map((f) => [f.hosts, f.entities, f.all])).toEqual([[['plain.com'], [], false]]);
    expect(Object.keys(index.frames!.hosts)).toEqual(['a.com>>', 'b.*>>']);
    expect(index).toMatchObject({ hosts: 3, calls: 3 });
  });

  it('runs them by the page around the frame, except on hosts left out', () => {
    const { frames } = emit(collect(['a.com>>,b.*>>,~chat.com##+js(set, v, 1)']));
    expect(inFrame(frames, 'player.net', 'www.a.com')).toEqual(['v']);
    expect(inFrame(frames, 'player.net', 'b.co.uk')).toEqual(['v']);
    expect(inFrame(frames, 'a.com', 'a.com')).toEqual(['v']);
    expect(inFrame(frames, 'st.chat.com', 'a.com')).toEqual([]);
    expect(inFrame(frames, 'player.net', 'other.org')).toEqual([]);
    // The page itself, and a frame of the site inside another one.
    expect(inFrame(frames, 'a.com', null)).toEqual([]);
    expect(inFrame(frames, 'a.com', 'other.org')).toEqual([]);
  });

  it('honours exceptions for the frames of a site, from every list', () => {
    const list = collect(['a.com>>##+js(set, v, 1)', 'b.com>>##+js(set, v, 1)', 'x.*>>##+js(set, v, 1)', 'a.com##+js(set, own, 1)']);
    const other = collect(['a.com>>#@#+js(set, v, 1)', 'sub.b.com>>#@#+js()', 'x.org>>#@#+js(set, v, 1)', 'a.com>>#@#+js(set, own, 1)']);
    const { frames, files } = emit(list, [other]);
    expect(Object.keys(frames!.hosts).sort()).toEqual(['b.com>>', 'x.*>>']);
    expect(inFrame(frames, 'player.net', 'b.com')).toEqual(['v']);
    expect(inFrame(frames, 'player.net', 'www.sub.b.com')).toEqual([]);
    expect(inFrame(frames, 'player.net', 'x.net')).toEqual(['v']);
    expect(inFrame(frames, 'player.net', 'x.org')).toEqual([]);
    // They say nothing about the site's own calls.
    expect(files[0]!.hosts).toEqual(['a.com']);
    expect(files[0]!.code).not.toContain('>>');
  });

  it('leaves out sites without scriptlets, as pages and as frames', () => {
    const { frames } = emit(collect(['a.com>>,b.com>>##+js(set, v, 1)']), [], { noScriptletHosts: ['a.com', 'quiet.net'] });
    expect(Object.keys(frames!.hosts)).toEqual(['b.com>>']);
    expect(inFrame(frames, 'quiet.net', 'b.com')).toEqual([]);
    expect(inFrame(frames, 'player.net', 'b.com')).toEqual(['v']);
  });

  it('writes no table for a list without such filters', () => {
    expect(emit(collect(['a.com##+js(set, v, 1)'])).frames).toBeNull();
    expect(emit(collect(['a.com>>##+js(set, v, 1)', '#@#+js()'])).frames).toBeNull();
  });

  it('does not take the form for hiding, procedural or HTML filters', () => {
    const { cosmetic, scriptlets } = splitList(
      ['a.com>>##.ad', 'a.com>>##.ad:has-text(x)', 'b.com,~c.com>>##.ad', 'a.com>>##+js(set, v, 1)', 'd.com##.ad'].join('\n'),
    );
    expect([...cosmetic.specific.keys()]).toEqual(['d.com']);
    expect([...cosmetic.procedural.keys()]).toEqual([]);
    expect(cosmetic.skipped.invalid).toBe(3);
    expect([...scriptlets.frames.keys()]).toEqual(['a.com>>']);
  });
});

describe('where a frame is', () => {
  const page: FrameNode = { frameId: 0, parentFrameId: -1, url: 'https://www.site.com/watch' };
  const player: FrameNode = { frameId: 5, parentFrameId: 0, url: 'https://player.net/e/1' };
  const srcdoc: FrameNode = { frameId: 6, parentFrameId: 5, url: 'about:srcdoc' };
  const inner: FrameNode = { frameId: 7, parentFrameId: 6, url: 'https://cdn.org/' };
  const frames = [page, player, srcdoc, inner];

  it('goes by the page in the address bar, however deep the frame is', () => {
    expect(framePlace(page, frames)).toEqual({ host: 'www.site.com', site: null });
    expect(framePlace(player, frames)).toEqual({ host: 'player.net', site: 'www.site.com' });
    expect(framePlace(inner, frames)).toEqual({ host: 'cdn.org', site: 'www.site.com' });
  });

  it('takes the nearest address for a frame that has none', () => {
    expect(framePlace(srcdoc, frames)).toEqual({ host: 'player.net', site: 'www.site.com' });
    expect(framePlace({ frameId: 8, parentFrameId: 0, url: 'about:blank' }, frames)).toEqual({ host: 'www.site.com', site: 'www.site.com' });
  });

  it('follows the frames of a page loaded ahead of time to that page', () => {
    const next: FrameNode = { frameId: 40, parentFrameId: -1, url: 'https://next.org/' };
    const ad: FrameNode = { frameId: 41, parentFrameId: 40, url: 'https://ad.net/' };
    expect(framePlace(ad, [...frames, next, ad])).toEqual({ host: 'ad.net', site: 'next.org' });
  });

  it('claims no site when the frames around it are unknown, gone or go in circles', () => {
    expect(framePlace(player, [])).toEqual({ host: 'player.net', site: null });
    expect(framePlace(inner, [page, inner])).toEqual({ host: 'cdn.org', site: null });
    const loop = [{ ...player, parentFrameId: 6 }, { ...srcdoc, parentFrameId: 5 }];
    expect(framePlace(loop[1]!, loop).host).toBe('player.net');
    expect(framePlace(player, [{ ...page, url: 'chrome-extension://abc/page.html' }]).site).toBeNull();
  });

  it('is in scope by its own host, and by its page for the filters of that page', () => {
    const except = (...hosts: string[]) => ({ all: true, hosts });
    expect(scriptletFrame(player, frames, except())).toEqual({ hostname: 'player.net', site: 'www.site.com', blank: false });
    expect(scriptletFrame(srcdoc, frames, except())).toEqual({ hostname: 'player.net', site: 'www.site.com', blank: true });
    // The page is paused, Relaxed or has its scriptlets off: only the frame's own filters are left.
    expect(scriptletFrame(player, frames, except('site.com'))).toEqual({ hostname: 'player.net', site: null, blank: false });
    expect(scriptletFrame(player, frames, except('player.net'))).toBeNull();
    expect(scriptletFrame(srcdoc, frames, except('player.net'))).toBeNull();
    expect(scriptletFrame({ ...page, url: 'about:blank' }, frames, except())).toBeNull();
  });
});

describe('handing calls over to the packaged code', () => {
  const { files } = emitRunners(['set-constant', 'ubo-set', 'ubo-aopr']);
  const run = files.find((f) => f.file === RUN_FILE)!;
  const code = [...files.filter((f) => f !== run && f.file.endsWith('setConstant.js')), run].map((f) => f.code).join('\n');
  const calls = { setConstant: [['ubo-set', 'velumFrame', '7']], missing: [['nothing']] };
  /** As the browser does: the function's source, without anything around it. */
  const hand = (batches: object) =>
    `(${handOver.toString()})(${[RUNNER_GLOBAL, RUN_KEY, batches, 'player.net'].map((a) => JSON.stringify(a)).join(', ')})`;
  const page = () => {
    const context = createContext({ console: { log() {} }, location: { hostname: 'player.net', href: 'https://player.net/' } });
    runInContext('var window = globalThis;', context);
    return { run: (script: string): unknown => runInContext(script, context) };
  };

  it.each([
    ['the calls', [hand(calls), code]],
    ['the code', [code, hand(calls)]],
  ])('runs them once when %s come first, and leaves nothing behind', (_, scripts) => {
    const p = page();
    p.run(scripts[0]!);
    expect(p.run('globalThis.velumFrame')).toBeUndefined();
    p.run(scripts[1]!);
    expect(p.run('globalThis.velumFrame')).toBe(7);
    expect(p.run(`${JSON.stringify(RUNNER_GLOBAL)} in globalThis`)).toBe(false);
  });

  it('goes by the last calls when a frame moved on before the code came', () => {
    const p = page();
    p.run(hand({ setConstant: [['ubo-set', 'velumOld', '1']] }));
    p.run(hand(calls));
    p.run(code);
    expect(p.run('[globalThis.velumOld, globalThis.velumFrame]')).toEqual([undefined, 7]);
  });

  it('keeps waiting for calls when the code comes twice', () => {
    const p = page();
    p.run(code);
    p.run(code);
    p.run(hand(calls));
    expect(p.run('globalThis.velumFrame')).toBe(7);
  });

  it('is written last, by a name no implementation can have', () => {
    expect(files.at(-1)).toBe(run);
    expect(run.code).not.toMatch(/\beval\b|new Function/);
  });
});

describe('the user’s filters for the frames inside a site', () => {
  const options = {
    trusted: true,
    checks: { isValidSelector, isSupportedProcedural },
    scriptletNames: new Set(['ubo-set', 'ubo-aopr', 'set-constant']),
  };
  const parse = (...lines: string[]) => parseFilters(lines.join('\n'), options);
  const view = (...lines: string[]) =>
    userView([{ rulesetId: userRulesetId(MINE), data: compiledFrom(parse(...lines), { rules: [], errors: [] }, 1) }]);

  it('are taken in both syntaxes, with their exceptions', () => {
    const parsed = parse('A.com>>,b.*>>,~chat.com##+js(set, v, 1)', "c.com>>#%#//scriptlet('set-constant', 'w', '1')");
    expect(parsed.problems).toEqual([]);
    expect(parsed.scriptlets).toEqual({
      'a.com>>': [['ubo-set', 'v', '1']],
      'b.*>>': [['ubo-set', 'v', '1']],
      'c.com>>': [['set-constant', 'w', '1']],
    });
    expect(parsed.scriptletExcept).toEqual({ 'chat.com': [['ubo-set', 'v', '1']] });
  });

  it('are explained where only a scriptlet can be meant', () => {
    const parsed = parse('a.com>>##.ad', 'a.com>>#@#.ad', 'a.com>>#@#+js()', 'b.com,~a.com>>##.ad:has-text(x)', '>>##+js(set, v, 1)');
    expect(parsed.problems.map((p) => [p.line, p.text?.key, p.text?.vars?.domain])).toEqual([
      [1, 'lint_frames_scriptlets_only', 'a.com>>'],
      [2, 'lint_frames_scriptlets_only', 'a.com>>'],
      [3, 'lint_frames_scriptlets_only', 'a.com>>'],
      [4, 'lint_frames_scriptlets_only', 'a.com>>'],
      [5, 'lint_bad_domain', '>>'],
    ]);
    expect(parsed.specific).toEqual({});
  });

  it('run by the page around the frame', () => {
    const v = view('a.com>>,~chat.com##+js(set, v, 1)', 'player.net##+js(set, own, 1)', '##+js(aopr, all)', 'sub.a.com>>#@#+js(set, v, 1)');
    const names = (hostname: string, site: string | null, blank = false) => userFrameCalls(v, { hostname, site, blank }).map((c) => c.call[1]).sort();
    expect(names('player.net', 'www.a.com')).toEqual(['all', 'own', 'v']);
    expect(names('player.net', 'sub.a.com')).toEqual(['all', 'own']);
    expect(names('chat.com', 'a.com')).toEqual(['all']);
    expect(names('a.com', null)).toEqual(['all']);
    // Without an address of its own a frame gets nothing that is not meant for it.
    expect(names('player.net', 'a.com', true)).toEqual(['v']);
    const [first] = userScriptletCalls(v, 'x.org', 'a.com');
    expect(scriptletFilter(first!.call, first!.host)).toBe('a.com>>##+js(ubo-set, v, 1)');
  });
});

describe('filter updates', () => {
  it('leave filters for the frames inside a site to the next release', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'velum-frames-'));
    try {
      const { frames } = emit(collect(['a.com>>##+js(set, v, 1)']));
      mkdirSync(path.join(dir, 'scriptlets'), { recursive: true });
      writeFileSync(path.join(dir, 'scriptlets/ads-test.frames.json'), JSON.stringify(frames));
      const index = { buildId: 'b1', lists: [{ rulesetId: 'ads-test' }] } as unknown as CompiledIndex & { buildId: string };
      const snapshot = (await readSnapshot(dir, index)).lists['ads-test']!;
      expect(snapshot.scriptlets).toEqual({ 'a.com>>': ['["ubo-set","v","1"]'] });
      const stats = { deferred: 0 };
      expect(diffScriptlets({ ...snapshot, scriptlets: {} }, snapshot, new Set(['ubo-set']), stats)).toEqual({});
      expect(stats.deferred).toBe(1);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});
