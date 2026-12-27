import { describe, expect, it, beforeAll } from 'vitest';
import { Filter, FilterConverter } from '@adguard/dnr-converter';
import { isSupportedProcedural, isValidSelector } from '../scripts/lib/split';
import {
  applyConversion,
  compiledFrom,
  conversionMessage,
  listTitle,
  liftedOn,
  MINE,
  parseFilters,
  planUserRules,
  subscriptionUrl,
  USER_RULE_BASE,
  userGenericOff,
  userGenericSelectors,
  userRulesetId,
  userScriptletCalls,
  userSiteSelectors,
  userView,
  type CompiledFilters,
  type Conversion,
  type ParseOptions,
} from '../src/engine/user-filters-core';
import { highlightLine } from '../src/engine/filter-highlight';

const NAMES = new Set(['ubo-set-constant', 'ubo-set-constant.js', 'set-constant', 'ubo-trusted-set-cookie', 'trusted-set-cookie', 'ubo-aopr']);
const options = (trusted = true): ParseOptions => ({ trusted, checks: { isValidSelector, isSupportedProcedural }, scriptletNames: NAMES });

beforeAll(async () => {
  // As in `scripts/build-lists.ts`: no DNR API in Node.
  const entry = new URL(import.meta.resolve('@adguard/dnr-converter'));
  const mod = (await import(new URL('./re2-regexp/re2-validator.js', entry).href)) as {
    re2Validator: { setValidator(fn: (re: string) => Promise<boolean>): void };
  };
  mod.re2Validator.setValidator(async () => true);
});

/** The converter, run in Node. */
async function convert(filters: string[]): Promise<Conversion> {
  const conversion: Conversion = { rules: [], errors: [] };
  if (filters.length) {
    const [result] = await new FilterConverter().convert([new Filter(1, filters.join('\n'))], { resourcesPath: '/redirects', withSourceMap: true });
    for (const rule of (await result!.ruleset.getDeclarativeRules()) as unknown as Conversion['rules'][number]['rule'][]) {
      const [first] = await result!.ruleset.getRulesById(rule.id!);
      conversion.rules.push({ rule, source: first!.sourceRule });
    }
    for (const e of result!.errors as { message: string }[]) {
      const filter = /in the rule: "(.*)"$/s.exec(e.message)?.[1];
      if (filter) conversion.errors.push({ filter, message: e.message });
    }
  }
  return conversion;
}

/** The page-side compile step, with the converter run in Node. */
async function compile(text: string, trusted = true): Promise<CompiledFilters> {
  const parsed = parseFilters(text, options(trusted));
  const conversion = await convert(parsed.networkLines.map((l) => l.filter));
  return compiledFrom(parsed, conversion, 1, undefined, await convert(parsed.popupLines.map((l) => l.filter)));
}

describe('parsing the user’s filters', () => {
  it('takes HTML filters for Firefox, with their exceptions', () => {
    const lines = [
      '!#if cap_html_filtering',
      'a.com,~b.a.com##^script:has-text(x)',
      '!#endif',
      'c.com#@#^script:has-text(x)',
      '##^script',
      'd.com##^script:remove()',
    ].join('\n');
    const p = parseFilters(lines, { ...options(true), firefox: true });
    expect(p.html).toEqual({ 'a.com': ['script:has-text(x)'] });
    expect(p.lifted).toEqual({ 'b.a.com': ['^script:has-text(x)'], 'c.com': ['^script:has-text(x)'] });
    expect(p.problems.map((x) => x.text?.key)).toEqual(['lint_html_needs_domain', 'lint_html_unsupported']);
    // Chromium has no way to run them.
    const chromium = parseFilters(lines, options(true));
    expect(chromium.html).toBeUndefined();
    expect(chromium.problems.every((x) => x.text?.key === 'lint_html_filter')).toBe(true);
  });

  it('compiles `$popup` filters apart from the network rules', async () => {
    const data = await compile(['||pop.example^$popup,3p', '||mixed.example^$script,popup', '@@||shop.example^$document'].join('\n'));
    expect(data.problems).toEqual([]);
    expect(data.popups!.map((p) => [p.source, p.rule.action.type]).sort()).toEqual([
      ['@@||shop.example^$document', 'allow'],
      ['||mixed.example^$script,popup', 'block'],
      ['||pop.example^$popup,3p', 'block'],
    ]);
    expect(data.popups!.every((p) => (p.rule.condition.resourceTypes as string[]).join() === 'main_frame')).toBe(true);
    expect(data.network.map((n) => n.source).sort()).toEqual(['@@||shop.example^$document', '||mixed.example^$script,popup']);
    expect(data.network.find((n) => n.source.startsWith('||'))!.rule.condition.resourceTypes).toEqual(['script']);
  });

  it('reports a `$popup` filter it cannot use on its line', async () => {
    const data = await compile('||ok.example^$popup\n||bad.example^$popup,nosuchoption');
    expect(data.popups).toHaveLength(1);
    expect(data.problems.map((p) => p.line)).toEqual([2]);
  });

  it('sorts lines into network, hiding, procedural and scriptlet filters', async () => {
    const data = await compile(
      [
        '! a comment',
        '||ads.example.com^',
        '0.0.0.0 tracker.example',
        'example.com##.promo',
        '##.ad-banner',
        '##div[aria-label="Sponsored"]',
        'news.example##.card:has-text(Sponsored)',
        'example.com##+js(set-constant, ads, false)',
        "example.org#%#//scriptlet('set-constant', 'x', '1')",
        '##+js(aopr, adblock)',
        '[Adblock Plus 2.0]',
        '',
      ].join('\n'),
    );
    expect(data.filters).toBe(9);
    expect(data.network.map((n) => n.source)).toEqual(['||ads.example.com^', '||tracker.example^']);
    expect(data.specific).toEqual({ 'example.com': ['.promo'] });
    expect(data.generic).toEqual({ '.ad-banner': ['.ad-banner'], '*': ['div[aria-label="Sponsored"]'] });
    expect(data.procedural).toEqual({ 'news.example': ['.card:has-text(Sponsored)'] });
    expect(data.scriptlets).toEqual({
      'example.com': [['ubo-set-constant', 'ads', 'false']],
      'example.org': [['set-constant', 'x', '1']],
      '*': [['ubo-aopr', 'adblock']],
    });
    expect(data.problems).toEqual([]);
  });

  it('reports what it cannot apply, with the line', async () => {
    const data = await compile(
      [
        '||x.com^$unknownopt',
        'example.com##+js(no-such-scriptlet)',
        'example.com#%#window.x = 1',
        'example.com#$#body { color: red }',
        '##.x:has-text(y)',
        'example.com##div[',
        'example.com##^script',
        '/(?:/,regex/foo',
      ].join('\n'),
    );
    const byLine = Object.fromEntries(data.problems.map((p) => [p.line, p.message]));
    expect(byLine[1]).toMatch(/Unknown modifier/);
    expect(byLine[2]).toBe('Unknown scriptlet no-such-scriptlet');
    expect(byLine[3]).toMatch(/JavaScript filters/);
    expect(byLine[4]).toMatch(/CSS injection/);
    expect(byLine[5]).toMatch(/need a domain/);
    expect(byLine[6]).toBe('Invalid CSS selector');
    expect(byLine[7]).toMatch(/HTML filters/);
    expect(data.problems.every((p) => p.level === 'error')).toBe(true);
    expect(data.problemCount).toBe(data.problems.length);
  });

  it('allows trusted scriptlets only in My filters', () => {
    const line = 'example.com##+js(trusted-set-cookie, a, b)';
    expect(parseFilters(line, options(true)).scriptlets).toEqual({ 'example.com': [['trusted-set-cookie', 'a', 'b', '', '/']] });
    const sub = parseFilters(line, options(false));
    expect(sub.scriptlets).toEqual({});
    expect(sub.problems[0]?.message).toMatch(/only from your own filters/);
  });

  it('turns site exceptions into scopes and keeps their network part', () => {
    const p = parseFilters(
      ['@@||a.example^$elemhide', '@@||b.example^$generichide', '@@||c.example^$jsinject', '@@||d.example^$document', 'e.example#@#+js()'].join('\n'),
      options(),
    );
    expect(p.sites).toEqual({
      noCosmetics: ['a.example', 'd.example'],
      noGeneric: ['b.example'],
      noScriptlets: ['a.example', 'c.example', 'd.example', 'e.example'],
    });
    // Only `$document` means something to the network.
    expect(p.networkLines.map((l) => l.filter)).toEqual(['@@||d.example^$document']);
  });

  it('takes uBlock Origin’s `from=` and `reason=`, and shows the filter as written', async () => {
    const lines = ['*$script,3p,from=shop.example|~m.shop.example', '||bad.example^$script,reason="A copy, not the site"', '||tab.example^$popup,from=shop.example'];
    const c = await compile(lines.join('\n'));
    expect(c.problems).toEqual([]);
    expect(c.network.map((n) => n.source)).toEqual(lines.slice(0, 2));
    expect(c.network[0]!.rule.condition).toMatchObject({ initiatorDomains: ['shop.example'], excludedInitiatorDomains: ['m.shop.example'] });
    expect(c.popups).toMatchObject([{ source: lines[2], rule: { condition: { initiatorDomains: ['shop.example'] } } }]);
  });

  it('makes no exception of a line that cancels one', async () => {
    const c = await compile('@@||b.example^$generichide,badfilter\n@@||a.example^$document,badfilter');
    expect(c.sites).toEqual({ noCosmetics: [], noGeneric: [], noScriptlets: [] });
    expect(c).toMatchObject({ network: [], problems: [] });
  });

  it('lifts selectors per site and everywhere', () => {
    const p = parseFilters(['##.ad', '##.gone', '#@#.gone', 'example.com#@#.ad', 'a.com,~b.a.com##.x'].join('\n'), options());
    expect(p.generic).toEqual({ '.ad': ['.ad'] });
    expect(p.lifted).toEqual({ '': ['.gone'], 'example.com': ['.ad'], 'b.a.com': ['.x'] });
    expect(p.specific).toEqual({ 'a.com': ['.x'] });
  });

  it('honours !#if blocks and reports bad domains', () => {
    const p = parseFilters(['!#if env_firefox', '||firefox-only.example^', '!#endif', 'exa_mple.com##.x'].join('\n'), options());
    expect(p.networkLines).toEqual([]);
    expect(p.problems[0]).toMatchObject({ line: 4, message: expect.stringMatching(/Unsupported domain/) });
  });

  it('rejects rules that leave the bundled resources or target tabs', () => {
    const parsed = parseFilters('||a.example^\n||b.example^', options());
    const { network, problems } = applyConversion(parsed, {
      rules: [
        { rule: { id: 1, action: { type: 'block' }, condition: { urlFilter: '||a.example^' } }, source: '||a.example^' },
        { rule: { id: 2, action: { type: 'redirect', redirect: { url: 'https://evil.example/' } }, condition: {} }, source: '||b.example^' },
      ],
      errors: [],
    });
    expect(network).toEqual([{ rule: { action: { type: 'block' }, condition: { urlFilter: '||a.example^' } }, source: '||a.example^' }]);
    expect(problems).toMatchObject([{ line: 2, level: 'error' }]);
  });

  it('cleans converter messages', () => {
    expect(conversionMessage('"Unknown modifier: x" in the rule: "||a^$x"')).toBe('Unknown modifier: x');
  });
});

describe('the rule budget', () => {
  const source = (id: string, n: number, regex = 0): { rulesetId: string; data: CompiledFilters } => ({
    rulesetId: userRulesetId(id),
    data: {
      ...parseFilters('', options()),
      format: 1,
      compiledAt: 0,
      network: Array.from({ length: n }, (_, i) => ({
        rule: { action: { type: 'block' }, condition: i < regex ? { regexFilter: `a${i}` } : { urlFilter: `||h${i}.example^` } },
        source: `f${i}`,
      })),
      problems: [],
      problemCount: 0,
    } as CompiledFilters,
  });

  it('applies sources in order, all or nothing, with ids from the user range', () => {
    const plan = planUserRules([source(MINE, 3), source('big', 10), source('small', 2, 2)], { rules: 8, regex: 5, unsafe: 5 });
    expect(plan.skipped).toEqual(['user-big']);
    expect(plan.rules.map((r) => r.id)).toEqual([0, 1, 2, 3, 4].map((i) => USER_RULE_BASE + i));
    expect(plan.origins[USER_RULE_BASE + 3]).toEqual(['user-small', 'f0']);
  });

  it('counts regular expressions against their own cap', () => {
    expect(planUserRules([source(MINE, 4, 4)], { rules: 100, regex: 3, unsafe: 5 }).skipped).toEqual(['user-mine']);
  });
});

describe('lookups', () => {
  const view = async () => {
    const mine = await compile(
      [
        'example.com##.promo',
        'example.com##.card:has-text(Ad)',
        '##.ad',
        '##body > .overlay',
        'example.com#@#.ad',
        'example.com##+js(set-constant, a, 1)',
        '##+js(aopr, b)',
        'sub.example.com#@#+js(set-constant, a, 1)',
        '@@||quiet.example^$generichide',
      ].join('\n'),
    );
    return userView([{ rulesetId: userRulesetId(MINE), data: mine }]);
  };

  it('finds site-specific and procedural selectors for a host and its subdomains', async () => {
    const v = await view();
    expect(userSiteSelectors(v, 'www.example.com', 'specific').map((s) => s.selector)).toEqual(['.promo']);
    expect(userSiteSelectors(v, 'example.com', 'procedural').map((s) => s.selector)).toEqual(['.card:has-text(Ad)']);
    expect(userSiteSelectors(v, 'other.example', 'specific')).toEqual([]);
  });

  it('applies generic hiding by key, minus lifted selectors and $generichide sites', async () => {
    const v = await view();
    expect(userGenericSelectors(v, 'news.example', ['.ad'], true).map((s) => s.selector)).toEqual(['.ad', 'body > .overlay']);
    expect(userGenericSelectors(v, 'news.example', ['.ad'], false).map((s) => s.selector)).toEqual(['.ad']);
    expect(userGenericSelectors(v, 'example.com', ['.ad'], false)).toEqual([]);
    expect(liftedOn(v, 'www.example.com').has('.ad')).toBe(true);
    expect(userGenericOff(v, 'www.quiet.example')).toBe(true);
    expect(userGenericSelectors(v, 'quiet.example', ['.ad'], true)).toEqual([]);
  });

  it('runs scriptlets per site and everywhere, minus the user’s exceptions', async () => {
    const v = await view();
    expect(userScriptletCalls(v, 'example.com').map((c) => [c.host, c.call])).toEqual([
      ['example.com', ['ubo-set-constant', 'a', '1']],
      [null, ['ubo-aopr', 'b']],
    ]);
    expect(userScriptletCalls(v, 'sub.example.com').map((c) => c.call[0])).toEqual(['ubo-aopr']);
  });
});

describe('helpers', () => {
  it('refuses trusted scriptlets to subscriptions, under any name', () => {
    const names = new Set([...NAMES, 'ubo-trusted-replace-node-text']);
    const parse = (text: string, trusted: boolean) => parseFilters(text, { ...options(trusted), scriptletNames: names });
    const rpnt = 'example.com##+js(rpnt, script, a, b)';
    expect(parse(rpnt, false).scriptlets).toEqual({});
    expect(parse(rpnt, false).problems[0]?.text?.key).toBe('lint_scriptlet_trusted');
    expect(parse(rpnt, true).scriptlets['example.com']).toEqual([['ubo-trusted-replace-node-text', 'script', 'a', 'b']]);
  });

  it('says when only the arguments of a scriptlet are not supported', () => {
    const keys = (text: string) => parseFilters(text, options()).problems.map((p) => p.text?.key);
    expect(keys('example.com##+js(set-constant, a, 1, as, thing)')).toEqual(['lint_scriptlet_form']);
    expect(keys('example.com##+js(nope)')).toEqual(['lint_scriptlet_unknown']);
  });

  it('accepts only plain web addresses for subscriptions', () => {
    expect(subscriptionUrl('https://example.com/list.txt#x')?.href).toBe('https://example.com/list.txt');
    expect(subscriptionUrl('file:///etc/passwd')).toBeNull();
    expect(subscriptionUrl('https://user:pw@example.com/')).toBeNull();
    expect(subscriptionUrl('not a url')).toBeNull();
  });

  it('reads a list title', () => {
    expect(listTitle('[Adblock Plus 2.0]\n! Title: My List\n||a^')).toBe('My List');
    expect(listTitle('||a^')).toBeUndefined();
  });
});

describe('highlighting', () => {
  const kinds = (line: string) => highlightLine(line).map((t) => `${t.kind}:${t.text}`);

  it('splits filters into tokens', () => {
    expect(kinds('! comment')).toEqual(['comment:! comment']);
    expect(kinds('!#if env_chromium')).toEqual(['directive:!#if env_chromium']);
    expect(kinds('example.com##.ad')).toEqual(['domain:example.com', 'separator:##', 'selector:.ad']);
    expect(kinds('##+js(set-constant, a, 1)')).toEqual(['separator:##', 'scriptlet:+js(', 'scriptlet:set-constant', 'selector:, a, 1)']);
    expect(kinds('@@||a.example^$document')).toEqual(['exception:@@', 'pattern:||a.example^', 'option:$document']);
    expect(kinds('/ad$/$script')).toEqual(['pattern:/ad$/', 'option:$script']);
    expect(highlightLine('').length).toBe(0);
  });
});
