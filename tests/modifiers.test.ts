import { describe, expect, it } from 'vitest';
import { isTextResponse, ModifierIndex, parseRedirect, parseReplace, replaceIn, type ModifierData } from '../src/engine/modifiers-core';
import { isModifier, modifierData, readModifier } from '../src/engine/modifiers-compile';
import { prepareRequest } from '../src/engine/webrequest-core';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array | undefined) => new TextDecoder().decode(b);

describe('values', () => {
  it('reads /pattern/text/flags as uBlock Origin does', () => {
    expect(parseReplace('/"adSlots"/"no_ads"/')).toEqual({ regex: 'adSlots', text: 'no_ads', flags: '' });
    expect(parseReplace(String.raw`/a\/b\$/<\/VAST>\,/gs`)).toEqual({ regex: 'a/b$', text: '</VAST>,', flags: 'gs' });
    expect(parseReplace(String.raw`/a\\/b/`)).toEqual({ regex: String.raw`a\\`, text: 'b', flags: '' });
    expect(parseReplace('/popunder//')).toEqual({ regex: 'popunder', text: '', flags: '' });
    for (const bad of ['', 'a', '//b/', '/a/b', '/(/b/', '/a/b/zz', 'json:$.a']) expect(parseReplace(bad), bad).toBeNull();
  });

  it('reads the priority of a resource', () => {
    expect(parseRedirect('noop-1s.mp4:10')).toEqual({ name: 'noop-1s.mp4', priority: 10 });
    expect(parseRedirect('nooptext:-1')).toEqual({ name: 'nooptext', priority: -1 });
    expect(parseRedirect('google-analytics.com/analytics.js')).toEqual({ name: 'google-analytics.com/analytics.js', priority: 0 });
  });
});

describe('editing a response', () => {
  const filter = (value: string) => ({ condition: {}, source: value, value, ...parseReplace(value)! });

  it('applies the filters in turn and names those that found something', () => {
    const [a, b, c] = [filter('/one/two/'), filter('/two/three/g'), filter('/none/x/')];
    const r = replaceIn(enc('\ufeffone two — ї'), [a, b, c], 'text/plain')!;
    expect(dec(r.body)).toBe('three three — ї');
    expect([...r.body.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(r.by).toEqual([a, b]);
    expect(replaceIn(enc('zero'), [a, b, c], '')).toBeNull();
  });

  it('keeps every other byte of a page in another encoding', () => {
    const body = Uint8Array.from([0xe9, 0x20, ...enc('open()'), 0xff]);
    const r = replaceIn(body, [filter('/open/null/'), filter('/é/e/')], 'text/html; charset=windows-1252')!;
    expect([...r.body]).toEqual([0xe9, 0x20, ...enc('null()'), 0xff]);
    expect(r.by).toHaveLength(1);
    expect(replaceIn(body, [filter('/open/null/')], 'text/html; charset=shift_jis')).toBeNull();
  });

  it('reads text only', () => {
    const base = { type: 'xmlhttprequest', method: 'post', statusCode: 200, contentType: 'application/json; charset=UTF-8', disposition: '' };
    expect(isTextResponse(base)).toBe(true);
    expect(isTextResponse({ ...base, contentType: '' })).toBe(true);
    for (const other of [{ type: 'image' }, { method: 'put' }, { statusCode: 0 }, { contentType: 'application/pdf' }, { disposition: 'attachment; filename=a' }])
      expect(isTextResponse({ ...base, ...other }), JSON.stringify(other)).toBe(false);
  });
});

/** Compiles filters with a stand-in for the converter that knows hosts, sites and types. */
function compile(...filters: string[]): ModifierData {
  const TYPES: Record<string, string> = { script: 'script', image: 'image', frame: 'sub_frame', xhr: 'xmlhttprequest', doc: 'main_frame' };
  const lines = filters.map((f) => readModifier(f)!);
  const rules = lines.map(({ filter }) => {
    const [pattern = '', options = ''] = filter.split('$');
    const list = options.split(',').filter(Boolean);
    const domain = list.find((o) => o.startsWith('domain='))?.slice(7).split('|');
    const types = list.flatMap((o) => TYPES[o] ?? []);
    const redirect = list.find((o) => o.startsWith('redirect='))?.slice(9);
    return {
      source: filter,
      rule: {
        action: redirect ? { type: 'redirect', redirect: { extensionPath: `/redirects/${redirect}` } } : { type: 'block' },
        condition: {
          ...(pattern && pattern !== '*' ? { urlFilter: pattern } : {}),
          ...(domain ? { initiatorDomains: domain } : {}),
          ...(types.length ? { resourceTypes: types } : {}),
        },
      },
    };
  });
  const { data, missing } = modifierData(lines, rules);
  expect(missing).toEqual([]);
  return data;
}
const index = (...lists: string[][]) => new ModifierIndex(lists.map((l, i) => ({ rulesetId: `list-${i}`, ...compile(...l) })));
const request = (url: string, type: string, page = 'https://site.example/') => prepareRequest({ url, type, documentUrl: page, originUrl: page })!;

describe('filters', () => {
  it('are told apart from other network filters', () => {
    expect(isModifier('||a.example^$script,replace=/a/b/')).toBe(true);
    expect(isModifier('@@||a.example^$cname')).toBe(true);
    expect(isModifier('||a.example^$redirect=noopjs')).toBe(false);
    expect(isModifier('||a.example/replace=1$script')).toBe(false);
  });

  it('that cannot be applied are refused', () => {
    for (const f of ['||a.example^$cname', '@@||a.example^$cname,script', '||a.example^$replace', '||a.example^$replace=/(/a/', '*$script,redirect-rule'])
      expect(readModifier(f), f).toBeNull();
  });

  it('$replace covers pages where it names no type, and duplicates of two lists apply once', () => {
    const i = index(['||a.example^$replace=/a/b/', '||a.example^$script,replace=/c/d/'], ['||a.example^$replace=/a/b/']);
    const values = (type: string) => i.replaceFor(request('https://a.example/x', type)).map((f) => `${f.rulesetId} ${f.value}`);
    expect(values('main_frame')).toEqual(['list-0 /a/b/']);
    expect(values('script')).toEqual(['list-0 /a/b/', 'list-0 /c/d/']);
    expect(values('image')).toEqual([]);
  });

  it('exceptions take back filters of their value, or all, from every list', () => {
    const filters = ['||a.example^$script,replace=/a/b/', '||a.example^$script,replace=/c/d/'];
    const left = (...except: string[]) => index(filters, except).replaceFor(request('https://a.example/x', 'script')).map((f) => f.value);
    expect(left('@@||a.example^$script,replace=/a/b/')).toEqual(['/c/d/']);
    expect(left('@@||a.example^$script,replace')).toEqual([]);
    expect(left('@@||b.example^$script,replace')).toHaveLength(2);
  });

  it('$redirect-rule gives the resource of highest priority', () => {
    const req = request('https://ads.example/a.js', 'script');
    const pick = (...f: string[]) => index(f).redirectFor(req);
    expect(pick('*$image,redirect-rule=1x1.gif')).toBeNull();
    expect(pick('*$script,redirect-rule=noopjs', '||ads.example^$script,redirect-rule=ads.js:5')).toBe('/redirects/ads.js');
    expect(pick('||ads.example^$script,redirect-rule=none:10', '*$script,redirect-rule=noopjs')).toBeNull();
    expect(pick('*$script,redirect-rule=noopjs', '@@||ads.example^$script,redirect-rule')).toBeNull();
    expect(pick('*$script,redirect-rule=noopjs', '@@||ads.example^$script,redirect-rule=ads.js')).toBe('/redirects/noopjs');
    expect(pick('*$script,redirect-rule=noopjs,important', '@@||ads.example^$script,redirect-rule', '*$script,redirect-rule=ads.js:9')).toBe('/redirects/noopjs');
  });

  it('$cname names the site of the page, not of the request', () => {
    const i = index(['@@||site.example^$cname']);
    expect(i.exceptsUncloaking(request('https://x.other.example/a.js', 'script'))).toBe(true);
    expect(i.exceptsUncloaking(request('https://x.other.example/a.js', 'script', 'https://sub.site.example/'))).toBe(true);
    expect(i.exceptsUncloaking(request('https://site.example/a.js', 'script', 'https://other.example/'))).toBe(false);
  });
});
