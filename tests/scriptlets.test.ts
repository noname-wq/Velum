import { describe, expect, it } from 'vitest';
import {
  collectScriptlet,
  emitScriptletFiles,
  emptyScriptletSet,
  mergeExceptions,
  resolveScriptletName,
  shardKey,
  splitAdgArgs,
  splitUboArgs,
  type ScriptletSet,
} from '../scripts/lib/scriptlets';
import { checkRedirects, REDIRECTS_PATH } from '../scripts/lib/redirects';
import { hostMatchPatterns, relevantPaused } from '../src/engine/scriptlets';

const COSMETIC_RE = /^([^\s/|$#]*)(#@?#|#@?%#)(.*)$/;

function collect(lines: string[], trusted = false): ScriptletSet {
  const set = emptyScriptletSet();
  for (const line of lines) {
    const [, domains = '', sep = '', body = ''] = COSMETIC_RE.exec(line)!;
    collectScriptlet(set, domains, sep, body, trusted);
  }
  return set;
}

/** Runs a generated file against a fake page and returns the window it modified. */
function runGenerated(code: string, hostname: string): Record<string, unknown> {
  const win: Record<string, unknown> = {};
  new Function('location', 'window', code)({ hostname }, win);
  return win;
}

describe('scriptlet arguments', () => {
  it('splits uBO arguments with escapes and quotes', () => {
    expect(splitUboArgs('set, a.b, true')).toEqual(['set', 'a.b', 'true']);
    expect(splitUboArgs('acs, Math, /a\\,b/')).toEqual(['acs', 'Math', '/a,b/']);
    expect(splitUboArgs("rmnt, script, 'x, y'")).toEqual(['rmnt', 'script', 'x, y']);
    expect(splitUboArgs('set-cookie, cmp, 1, , reload, 1')).toEqual(['set-cookie', 'cmp', '1', '', 'reload', '1']);
  });

  it('parses AdGuard arguments', () => {
    expect(splitAdgArgs(`'set-constant', 'a', "b \\"c\\""`)).toEqual(['set-constant', 'a', 'b "c"']);
    expect(splitAdgArgs('')).toEqual([]);
    expect(splitAdgArgs("'unterminated")).toBeNull();
  });

  it('resolves uBO names through AdGuard aliases', () => {
    expect(resolveScriptletName('set', 'ubo')).toBe('ubo-set');
    expect(resolveScriptletName('nostif.js', 'ubo')).toBe('ubo-nostif');
    expect(resolveScriptletName('no-such-scriptlet', 'ubo')).toBeNull();
    expect(resolveScriptletName('set-constant', 'adg')).toBe('set-constant');
  });
});

describe('collectScriptlet', () => {
  it('records site-specific, entity and generic calls', () => {
    const set = collect([
      'a.com,b.org##+js(set, x, true)',
      'google.*##+js(aopr, ads)',
      '##+js(nowebrtc)',
      "example.com#%#//scriptlet('set-constant', 'y', 'false')",
      'c.com##+js(made-up-scriptlet)',
      '*.wild.com##+js(set, z, 1)',
    ]);
    expect(set.specific.get('a.com')).toEqual(new Set(['["ubo-set","x","true"]']));
    expect(set.specific.get('b.org')).toEqual(new Set(['["ubo-set","x","true"]']));
    expect(set.specific.get('google.*')).toEqual(new Set(['["ubo-aopr","ads"]']));
    expect(set.specific.get('example.com')).toEqual(new Set(['["set-constant","y","false"]']));
    expect([...set.generic]).toEqual(['["ubo-nowebrtc"]']);
    expect(set.skipped).toEqual({ unsupported: 1, untrusted: 0, invalid: 1 });
  });

  it('records exceptions, including negated domains and #@#+js()', () => {
    const set = collect(['a.com,~m.a.com##+js(set, x, 1)', 'b.com#@#+js(set, x, 1)', 'c.com#@#+js()', '#@#+js(nowebrtc)']);
    expect(set.exceptions.get('m.a.com')).toEqual(new Set(['["ubo-set","x","1"]']));
    expect(set.exceptions.get('b.com')).toEqual(new Set(['["ubo-set","x","1"]']));
    expect(set.exceptions.get('c.com')).toEqual(new Set(['*']));
    expect(set.exceptions.get('')).toEqual(new Set(['["ubo-nowebrtc"]']));
  });

  it('allows trusted-* scriptlets only from trusted lists', () => {
    const line = "a.com#%#//scriptlet('trusted-set-cookie', 'consent', 'yes')";
    expect(collect([line]).skipped.untrusted).toBe(1);
    expect(collect([line], true).specific.get('a.com')?.size).toBe(1);
  });
});

describe('emitScriptletFiles', () => {
  it('applies exceptions from all lists and runs only matching calls in the page', () => {
    const list = collect(['a.com,b.com##+js(set, velumA, true)', 'a.com##+js(set, velumB, 1)', 'x.*##+js(set, velumE, false)']);
    const other = collect(['b.com#@#+js(set, velumA, true)', 'sub.a.com#@#+js()']);
    const index = emitScriptletFiles('ads-test', list, mergeExceptions([list, other]));
    expect(index.files).toHaveLength(1);
    const [file] = index.files;
    expect(file).toMatchObject({ file: 'scriptlets/ads-test/setConstant.js', hosts: ['a.com'], entities: ['x.*'], all: false });
    // b.com's only call is excepted, so b.com is not registered at all.
    expect(index.hosts).toBe(2);

    expect(runGenerated(file!.code, 'www.a.com')).toMatchObject({ velumA: true, velumB: 1 });
    expect(runGenerated(file!.code, 'sub.a.com')).toEqual({});
    expect(runGenerated(file!.code, 'x.co.uk')).toMatchObject({ velumE: false });
    expect(runGenerated(file!.code, 'example.org')).toEqual({});
  });

  it('drops scriptlets on $document / $elemhide / $jsinject sites', () => {
    const list = collect(['a.com##+js(set, v, 1)', 'b.com##+js(set, v, 1)']);
    const index = emitScriptletFiles('ads-test', list, new Map(), { noScriptletHosts: ['a.com'] });
    expect(index.files[0]!.hosts).toEqual(['b.com']);
  });

  it('shards large tables without splitting a domain from its subdomains', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `s${i}.d${i % 10}.com,d${i % 10}.com##+js(set, v, ${i})`);
    const index = emitScriptletFiles('ads-test', collect(lines), new Map(), {}, 8);
    expect(index.files.length).toBeGreaterThan(1);
    for (const f of index.files) {
      const keys = new Set(f.hosts.map(shardKey));
      for (const other of index.files) {
        if (other !== f) expect(other.hosts.some((h) => keys.has(shardKey(h)))).toBe(false);
      }
    }
    expect(new Set(index.files.flatMap((f) => f.hosts)).size).toBe(40);
  });

  it('puts generic calls in an .any file registered everywhere, lifted by $generichide', () => {
    const index = emitScriptletFiles('ads-test', collect(['##+js(set, velumG, true)']), new Map(), {
      genericHideHosts: ['quiet.net'],
    });
    expect(index.files[0]).toMatchObject({ file: 'scriptlets/ads-test/setConstant.any.js', all: true });
    expect(runGenerated(index.files[0]!.code, 'anything.net')).toMatchObject({ velumG: true });
    expect(runGenerated(index.files[0]!.code, 'www.quiet.net')).toEqual({});
  });
});

describe('scriptlet registration', () => {
  it('builds one match pattern per host', () => {
    expect(hostMatchPatterns(['a.com', '1.2.3.4', 'bad host'])).toEqual(['*://*.a.com/*', '*://1.2.3.4/*']);
  });

  it('excludes only paused hosts a script can match', () => {
    const reg = { file: 'f.js', hosts: ['example.com'], entities: [] };
    expect(relevantPaused(reg, ['www.example.com', 'com', 'other.org'])).toEqual(['www.example.com', 'com']);
    expect(relevantPaused({ ...reg, all: true }, ['other.org'])).toEqual(['other.org']);
  });
});

describe('redirects', () => {
  it('keeps redirects to shipped resources and blocks the rest', () => {
    const redirect = (file: string) => ({
      id: 1,
      action: { type: 'redirect', redirect: { extensionPath: `${REDIRECTS_PATH}/${file}` } },
      condition: { urlFilter: '||x.com/a.js' },
    });
    const { rules, used, missing } = checkRedirects([redirect('noopjs.js'), redirect('nope.js')], new Set(['noopjs.js']));
    expect(rules.map((r) => r.action.type)).toEqual(['redirect', 'block']);
    expect([...used]).toEqual(['noopjs.js']);
    expect(missing).toBe(1);
  });
});
