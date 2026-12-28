import { createContext, runInContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  collectScriptlet,
  emitScriptletFiles,
  emptyScriptletSet,
  mergeExceptions,
  scriptletFunction,
  shardKey,
  splitAdgArgs,
  splitUboArgs,
  type ScriptletSet,
} from '../scripts/lib/scriptlets';
import { checkRedirects, REDIRECTS_PATH } from '../scripts/lib/redirects';
import { isKnownScriptlet, isTrustedOnly, resolveCall } from '../src/engine/scriptlet-calls';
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
    expect(ubo('set, a, 1')).toEqual(['ubo-set', 'a', '1']);
    expect(ubo('nostif.js, x')).toEqual(['ubo-nostif', 'x']);
    expect(ubo('no-such-scriptlet')).toBeNull();
    expect(resolveCall('set-constant', ['a', '1'], 'adg', bundled)).toEqual(['set-constant', 'a', '1']);
  });
});

const bundled = (name: string) => scriptletFunction(name) !== undefined;
const ubo = (inner: string) => {
  const [name = '', ...args] = splitUboArgs(inner);
  return resolveCall(name, args, 'ubo', bundled);
};

describe('uBlock Origin calls the library would misread', () => {
  it.each([
    // Named arguments become positional ones.
    ['json-prune-fetch-response, ads, , propsToMatch, /api', ['ubo-json-prune-fetch-response', 'ads', '', '/api']],
    ['json-prune-xhr-response, ads, id, propsToMatch, /api, stackToMatch, x', ['ubo-json-prune-xhr-response', 'ads', 'id', '/api', 'x']],
    ['json-edit-fetch-response, .items.*[?.ad==true], propsToMatch, /feed', ['ubo-json-edit-fetch-response', '.items.*[?.ad==true]', '', '/feed']],
    ['set-cookie, seen, 1, , reload, 1', ['set-cookie-reload', 'seen', '1', '/']],
    ['aeld, click, atob, protect, 1', ['ubo-aeld', 'click', 'atob']],
    // Assignments need the trusted scriptlets, with strings and objects marked as JSON.
    ['trusted-json-edit, ..showAds=false', ['trusted-json-set', 'JSON.parse', '..showAds=json:false']],
    ['trusted-json-edit, .a.*[?.b=="c"]', ['ubo-json-edit', '.a.*[?.b=="c"]']],
    ['trusted-json-edit-fetch-response, .mode="0", propsToMatch, /s', ['trusted-json-set-fetch-response', '.mode=json:"0"', '', '', '/s']],
    ['trusted-json-edit-xhr-response, $+={"off":true}, propsToMatch, /s', ['trusted-json-set-xhr-response', '$+={"off":true}', '', '', '/s']],
    // Options go to Velum's own implementation under their names.
    ['rmnt, script, adblock, excludes, __next', ['ubo-remove-node-text', 'script', 'adblock', 'excludes', '__next']],
    ['rpnt, script, a, b, condition, c, stay', ['ubo-trusted-replace-node-text', 'script', 'a', 'b', 'condition', 'c', 'stay', '1']],
    ['trusted-rpfr, \'"adSlots"\', \'"no_ads"\', player?', ['trusted-replace-fetch-response', '"adSlots"', '"no_ads"', 'player?']],
    ['trusted-replace-xhr-response, a, , /player', ['ubo-trusted-replace-xhr-response', 'a', '', '/player']],
    ['trusted-set, a.b, json:"visible"', ['trusted-set-constant', 'a.b', '"visible"']],
    ['trusted-set, a.b, \'{"value": "iPhone"}\'', ['trusted-set-constant', 'a.b', '"iPhone"']],
    ['trusted-set, a.b, noopFunc', ['ubo-set-constant', 'a.b', 'noopFunc']],
    ['trusted-set-cookie, c, 1, , , domain, .example.com', ['trusted-set-cookie', 'c', '1', '', '/', 'example.com']],
    ['trusted-set-cookie, c.d, , 0', ['ubo-remove-cookie', '/^c\\.d$/']],
    ['trusted-set-local-storage-item, k, emptyArr', ['trusted-set-local-storage-item', 'k', '[]']],
    ['trusted-replace-argument, eval, 0, repl:/a/b/', ['trusted-replace-argument', 'eval', '0', 'replace:/a/b/']],
    ['trusted-replace-argument, eval, 0, , condition, ad', ['trusted-replace-argument', 'eval', '0', 'json:""', 'ad']],
    ['trusted-suppress-native-method, eval, \'"adsBlocked"\'', ['trusted-suppress-native-method', 'eval', '"adsBlocked"', 'prevent']],
    ['trusted-suppress-native-method, eval, \'"/chp_?ad/"\', abort', ['trusted-suppress-native-method', 'eval', '/chp_?ad/', 'abort']],
    ['set, Math.random, 1, as, function', ['ubo-set', 'Math.random', '1', 'asFunction']],
    ['set, a.b, false, runAt, interactive', ['ubo-set', 'a.b', 'false']],
    ['json-edit, ..ad_wall, matches, /ad_wall/', ['ubo-json-edit', '..ad_wall']],
    // Forms the library cannot read go to Velum's own implementation.
    ["json-edit, ..a.*[?.b], matches, '/^.{9,}/'", ['ubo-json-edit-object', '..a.*[?.b]', 'matches', '/^.{9,}/']],
    ['json-edit, .a.*[?..b^="ad"]', ['ubo-json-edit-object', '.a.*[?..b^="ad"]']],
    ['trusted-json-edit, .a=repl({"regex":"b"\\,"replacement":"c"})', ['ubo-trusted-json-edit-object', '.a=repl({"regex":"b","replacement":"c"})']],
    ['jsonl-edit-xhr-response, ..node[?.*.t=="ad"], propsToMatch, /graphql', ['ubo-jsonl-edit-xhr-response', '..node[?.*.t=="ad"]', 'propsToMatch', '/graphql']],
    ['trusted-edit-inbound-object, JSON.stringify, 0, [?.x][?.ua*="m"]+={"p":"q"}', ['ubo-trusted-edit-inbound-object', 'JSON.stringify', '0', '[?.x][?.ua*="m"]+={"p":"q"}']],
    ['trusted-edit-inbound-object, Object.keys, 0, [?.context.bidRequestId].*', ['ubo-trusted-edit-inbound-object', 'Object.keys', '0', '[?.context.bidRequestId].*']],
    ['trusted-prevent-dom-bypass, Node.prototype.appendChild, fetch Request', ['ubo-trusted-prevent-dom-bypass', 'Node.prototype.appendChild', 'fetch Request']],
    ['trusted-prevent-dom-bypass, Element.prototype.append', ['ubo-trusted-prevent-dom-bypass', 'Element.prototype.append']],
    ['trusted-override-element-method, HTMLElement.prototype.click, area\\, a[target]', ['ubo-trusted-override-element-method', 'HTMLElement.prototype.click', 'area, a[target]']],
    ['trusted-create-html, body, <b class="ad"></b>, , runAt, complete', ['ubo-trusted-create-html', 'body', '<b class="ad"></b>', '', 'runAt', 'complete']],
    ['trusted-create-html, body, <b class="ad"></b>, runAt, complete', ['ubo-trusted-create-html', 'body', '<b class="ad"></b>']],
    ['nobab', ['prevent-bab']],
    ['prevent-xhr, ads_', ['ubo-no-xhr-if', 'ads_']],
    // AdGuard's own positional arguments in uBlock Origin syntax stay as they are.
    ['set-cookie, a, 1, /, .example.com', ['set-cookie', 'a', '1', '/', 'example.com']],
    ['remove-node-text, #text, a, .parent', ['remove-node-text', '#text', 'a', '.parent']],
    ['addEventListener-defuser, load, a, , , true', ['ubo-aeld', 'load', 'a', '', '', 'true']],
  ])('%s', (inner, call) => {
    expect(ubo(inner)).toEqual(call);
    expect(bundled(call[0]!)).toBe(true);
  });

  it.each([
    'json-prune-fetch-response, ads, , propsToMatch, !/api',
    'json-edit, .a=1',
    'trusted-json-edit, .a=repl({"regex":"b"})',
    'trusted-json-edit, .a=nope',
    'json-edit, .a, unknownOption, b',
    'trusted-json-edit-fetch-response, .a[?..b=="c"]',
    'trusted-edit-inbound-object, JSON.stringify, x, .a',
    'trusted-override-element-method, HTMLElement.prototype.click, a, {"value":1}',
    'rmnt, script, a, unknownOption, b',
    'trusted-set, a.b, plain text',
    'trusted-set, a.b, json:9999999999',
    'trusted-set-cookie, a=b;, 1',
    'trusted-set-cookie, a, 1, , /some/path',
    'trusted-set-local-storage-item, k, $remove$',
    'trusted-replace-argument, String.prototype.includes, this, json:"a"',
    'trusted-replace-argument, eval, 0, add:1',
    'trusted-replace-outbound-text, atob, a, b, condition, c',
    'trusted-suppress-native-method, Storage.prototype.setItem, unquoted',
    'trusted-suppress-native-method, Node.prototype.removeChild, /^\\[object HTMLImageElement\\]$/',
    'trusted-click-element, 1000, #next',
    'trusted-prevent-xhr, ads, length:100',
  ])('leaves out %s', (inner) => expect(ubo(inner)).toBeNull());

  it('lets only trusted names assign values, whoever calls the scriptlet', () => {
    /** Whether the scriptlet, called under a name, changes any function of the page. */
    const acts = (called: string, args: string[]) => {
      const page = createContext({});
      runInContext('globalThis.window = globalThis; class XMLHttpRequest {}; window.XMLHttpRequest = XMLHttpRequest;', page);
      runInContext('var own = [JSON.parse, JSON.stringify, window.XMLHttpRequest];', page);
      runInContext(`${scriptletFunction(called)!.source}\nvelumEditObject(${JSON.stringify({ name: called })}, ${JSON.stringify(args)});`, page);
      return runInContext('own[0] !== JSON.parse || own[1] !== JSON.stringify || own[2] !== window.XMLHttpRequest', page) as boolean;
    };
    for (const inner of ['json-edit, .a[?..b=="c"].d=1', 'edit-inbound-object, JSON.stringify, 0, .a=1', 'jsonl-edit-xhr-response, .a=1']) {
      expect(ubo(inner), inner).toBeNull();
      const [name, ...args] = ubo(`trusted-${inner}`)!;
      expect(isTrustedOnly(name), name).toBe(true);
      expect(acts(name, args), name).toBe(true);
      // Filter updates bring resolved calls, past the check above: the scriptlet looks at its own name.
      const plain = name.replace('trusted-', '');
      expect(isTrustedOnly(plain)).toBe(false);
      expect(acts(plain, args), plain).toBe(false);
      expect(acts(plain, args.map((a) => a.replace('=1', ''))), plain).toBe(true);
    }
  });

  it('never carries code in HTML or in a query', () => {
    for (const inner of [
      "trusted-create-html, head, <img src='x' onerror='alert(1)'>",
      'trusted-create-html, head, <script>alert(1)</script>',
      'trusted-create-html, head, <a href="javascript:alert(1)">x</a>',
      'trusted-create-html, head, <iframe srcdoc="x"></iframe>',
      'trusted-json-edit, .a=call([null\\,"eval"\\,"1"])',
      'trusted-edit-inbound-object, JSON.stringify, 0, .a=call([null\\,"eval"\\,"1"])',
    ])
      expect(ubo(inner), inner).toBeNull();
  });

  it('asks for trust by what a scriptlet does, not by the name in the filter', () => {
    expect(isTrustedOnly(ubo('rpnt, script, a, b')![0])).toBe(true);
    expect(isTrustedOnly(ubo('rmnt, script, a')![0])).toBe(false);
    expect(collect(['a.com##+js(rpnt, script, a, b)']).skipped.untrusted).toBe(1);
    expect(collect(['a.com##+js(rpnt, script, a, b)'], true).specific.get('a.com')?.size).toBe(1);
  });

  it('translates exceptions the same way', () => {
    const line = '##+js(trusted-json-edit, ..showAds=false)';
    const set = collect([`a.com${line}`, `b.com${line.replace('##', '#@#')}`], true);
    expect(set.exceptions.get('b.com')).toEqual(set.specific.get('a.com'));
  });

  it('tells an unsupported form from an unknown name', () => {
    expect(isKnownScriptlet('trusted-set', 'ubo', bundled)).toBe(true);
    expect(isKnownScriptlet('set', 'ubo', bundled)).toBe(true);
    expect(isKnownScriptlet('no-such-scriptlet', 'ubo', bundled)).toBe(false);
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

  it('reads * as every site and leaves out whole endings', () => {
    const set = collect(['*,~edu,~localhost,~bad.example##+js(prevent-clipboard-write, /^mshta /i, domAlert, Beware)'], true);
    const key = '["ubo-trusted-prevent-clipboard-write","/^mshta /i","domAlert","Beware"]';
    expect([...set.generic]).toEqual([key]);
    for (const host of ['edu', 'localhost', 'bad.example']) expect(set.exceptions.get(host)).toEqual(new Set([key]));
    expect(set.skipped).toEqual({ unsupported: 0, untrusted: 0, invalid: 0 });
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

  it('keeps the exceptions of one file out of the others', () => {
    // `$generichide` lifts the generic calls on a site, not those that name it in a later file or list.
    const list = collect(['##+js(nowebrtc)', 'site.com##+js(set, velumS, 1)', 'a.com,~site.com##+js(set, velumA, 1)']);
    const exceptions = mergeExceptions([list]);
    const before = structuredClone(exceptions);
    const sites = { genericHideHosts: ['site.com'] };
    emitScriptletFiles('ads-first', list, exceptions, { ...sites, noScriptletHosts: ['other.org'] });
    expect(exceptions).toEqual(before);
    const own = emitScriptletFiles('ads-later', list, exceptions, sites).files.find((f) => !f.all)!;
    expect(own.hosts).toEqual(['a.com', 'site.com']);
    expect(runGenerated(own.code, 'www.site.com')).toMatchObject({ velumS: 1 });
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
