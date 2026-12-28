import { describe, expect, it } from 'vitest';
import { RE2 } from '@adguard/re2-wasm';
import { isSkippable, isSkipRule, parseSkip, parseSteps, runSteps, SKIP_CAPS, SKIP_RULE_END, skipRules, skipTarget, withoutMark, type SkipFilter } from '../src/engine/url-skip-core';
import { matchesCondition } from '../src/engine/dnr-match';
import { transformUrl } from '../src/engine/webrequest-core';
import { USER_PRIORITY } from '../src/engine/dnr';
import { isUrlSkip, splitUrlSkip, urlSkips } from '../scripts/lib/url-skips';

const PAGE = 'chrome-extension://velum/unwrap.html';
const dest = 'https://dest.example/a?x=1&y=2';
const enc = encodeURIComponent(dest);
const run = (url: string, steps: string) => runSteps(url, parseSteps(steps)!);

describe('steps', () => {
  it.each([
    [`https://go.example/?to=${enc}`, '?to'],
    [`https://go.example/?url=${encodeURIComponent(`https://b.example/?to=${enc}`)}`, '?url ?to'],
    [`https://go.example/#${dest}`, '#'],
    [`https://go.example/?${enc}`, '&1'],
    [`https://go.example/l/${btoa(dest)}`, String.raw`/\/l\/(aHR0c[^&#]+)/ -base64`],
    [`https://go.example/?u=a1${btoa(dest).replace(/=+$/, '')}`, '?u /^a1(.*)$/ -safebase64'],
    [`https://go.example/?to=${encodeURIComponent(enc)}`, '-blocked ?to -uricomponent'],
    ['https://go.example/r/dest.example/a?x=1&y=2', String.raw`/\/r\/(.+)/ +https`],
  ])('finds the destination of %s', (url, steps) => expect(run(url, steps)).toBe(dest));

  it('reads base64 of UTF-8 text and spaces in a parameter', () => {
    const url = 'https://dest.example/ї';
    const b64 = Buffer.from(url).toString('base64url');
    expect(run(`https://go.example/?u=${b64}`, '?u -safebase64')).toBe(url);
    expect(run('https://go.example/?to=https%3A%2F%2Fdest.example%2Fa+b', '?to')).toBe('https://dest.example/a%20b');
  });

  it.each([
    ['https://go.example/?x=1', '?to'],
    ['https://go.example/?to=nowhere', '?to'],
    ['https://go.example/?to=https%3A', '?to'],
    ['https://go.example/?to=javascript%3Aalert(1)', '?to'],
    ['https://go.example/?to=ftp%3A%2F%2Fa.example', '?to +https'],
    ['https://go.example/?to=%25%25', '?to -uricomponent'],
    ['https://go.example/?to=!', '?to -base64'],
    ['https://go.example/', '&1'],
    ['https://go.example/a', String.raw`/(go\.example.*)/ +https`],
  ])('finds none in %s', (url, steps) => expect(run(url, steps)).toBeNull());

  it('refuses steps it does not know', () => {
    for (const s of ['', '-rot13', '?', '&0', '/no-group/', '/(/', '+http']) expect(parseSteps(s), s).toBeNull();
  });
});

describe('filters', () => {
  it('takes the options that say which pages match', () => {
    const filter = '||go.example/*?$doc,1p,match-case,to=com|net,urlskip=?to -base64';
    expect(isUrlSkip(filter)).toBe(true);
    expect(splitUrlSkip(filter)).toEqual({ source: filter, page: '||go.example/*?$doc,match-case,to=com|net', steps: ['?to', '-base64'] });
    expect(splitUrlSkip('||go.example/$urlskip=/([^/]+$)/ -base64,doc')).toMatchObject({ page: '||go.example/$doc', steps: ['/([^/]+$)/', '-base64'] });
  });

  it('leaves out exceptions, filters for other requests and unknown steps', () => {
    for (const f of ['@@||a.example^$doc,urlskip=?u', '||a.example^$media,urlskip=?u', '||a.example^$doc,domain=b.example,urlskip=?u', '||a.example^$doc,urlskip=-rot13'])
      expect(splitUrlSkip(f), f).toBeNull();
    expect(isUrlSkip('||a.example/urlskip=1$doc')).toBe(false);
  });

  it('keeps each filter with the condition the converter gave it', () => {
    const a = splitUrlSkip('||a.example/?$doc,urlskip=?u')!;
    const b = splitUrlSkip('||a.example/?$doc,urlskip=?v')!;
    const rule = { id: 1, action: { type: 'block' }, condition: { urlFilter: '||a.example/?', resourceTypes: ['main_frame'] }, source: a.page };
    expect(urlSkips([a, b], [rule as never])).toEqual([
      { condition: rule.condition, steps: ['?u'], source: a.source },
      { condition: rule.condition, steps: ['?v'], source: b.source },
    ]);
  });
});

describe('rules', () => {
  const skip = (condition: object, steps = ['?to']): SkipFilter & { rulesetId: string } => ({
    condition: { resourceTypes: ['main_frame'], ...condition },
    steps,
    source: '',
    rulesetId: 'trackers-test-1',
  });
  const filters = [skip({ urlFilter: '||go.example^' }), skip({ urlFilter: '||go.example^' }, ['?url'])];

  it('marks a matched address and sends it to the unwrap page with the list', () => {
    const [first, , last] = skipRules(filters, PAGE);
    const url = `http://go.example:81/x?url=${enc}`;
    expect(matchesCondition(first!.condition, { url, type: 'main_frame', method: 'GET' })).toBe(true);
    expect(matchesCondition(first!.condition, { url, type: 'main_frame', method: 'POST' })).toBe(false);
    for (const from of [url, url.replace('//', '//user:pass@')]) {
      const marked = transformUrl(from, (first!.action.redirect as { transform: object }).transform)!;
      const m = new RegExp(last!.condition.regexFilter!).exec(marked)!;
      const fragment = `${m[2]}:${m[1]}${m[3]}`;
      expect(last!.action.redirect).toEqual({ regexSubstitution: `${PAGE}#\\2:\\1\\3` });
      expect(parseSkip(fragment)).toEqual({ rulesetId: 'trackers-test-1', url });
      expect(withoutMark(marked)).toBe(url);
    }
    expect(withoutMark(`https://user@go.example/?to=http://velum-skip-x@a.example/`)).toBe('https://user@go.example/?to=http://velum-skip-x@a.example/');
    expect(() => new RE2(last!.condition.regexFilter as string, 'u')).not.toThrow();
    expect(parseSkip(url)).toBeNull();
  });

  it('stays below the warning and within its ids and budgets', () => {
    const many = Array.from({ length: 900 }, (_, i) => skip(i % 2 ? { regexFilter: `^https://a${i}` } : { urlFilter: `||a${i}.example^` }));
    const rules = skipRules(many, PAGE);
    expect(rules).toHaveLength(SKIP_CAPS.rules + 1);
    expect(rules.filter((r) => r.condition.regexFilter)).toHaveLength(SKIP_CAPS.regex + 1);
    expect(rules.every((r) => isSkipRule(r.id) && r.priority! < USER_PRIORITY - 1)).toBe(true);
    expect(rules.at(-1)!.id).toBe(SKIP_RULE_END);
    expect(rules.at(-1)!.priority).toBeGreaterThan(rules[0]!.priority!);
    expect(skipRules([], PAGE)).toEqual([]);
  });

  it('uses the first filter that finds a destination', () => {
    expect(skipTarget(`https://go.example/?url=${enc}`, filters)).toBe(dest);
    expect(skipTarget('https://go.example/?none=1', filters)).toBeNull();
    expect(isSkippable('https://go.example/?none=1', filters)).toBe(true);
    expect(isSkippable('https://other.example/?https://go.example/', filters)).toBe(false);
  });
});
