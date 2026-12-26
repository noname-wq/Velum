import { describe, expect, it } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import {
  callKey,
  isPlainSelector,
  isUpdateRule,
  patchedAt,
  patchedHostFor,
  patchedHostsFor,
  patchedScriptletCalls,
  patchPopups,
  patchSelectors,
  planNetwork,
  UPDATE_CAPS,
  UPDATE_RULE_BASE,
  UpdateError,
  validateUpdate,
  verifySignedUpdate,
  type AddedRule,
  type UpdatePayload,
  type ValidationContext,
} from '../src/engine/updates-core';
import {
  canonical,
  diffGeneric,
  diffNetwork,
  diffPopups,
  diffScriptlets,
  diffSelectors,
  diffSnapshots,
  type ListSnapshot,
  type Snapshot,
} from '../scripts/lib/update-diff';
import { matchPopup, type SourcedPopupRule } from '../src/engine/popups-core';
import { rawPublicKey, signPayload } from '../scripts/updates';
import type { ScriptletTable } from '../src/engine/page-activity-core';
import type { DnrRule } from '../scripts/lib/optimize';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const PUBLIC = rawPublicKey(publicKey);
const other = generateKeyPairSync('ed25519');

const CTX: ValidationContext = {
  buildId: 'b1',
  rulesets: new Set(['ads-easylist', 'ads-ubo-filters']),
  trusted: new Set(['ads-ubo-filters']),
  scriptletNames: new Set(['set-constant', 'ubo-set-constant', 'trusted-set-cookie']),
};

const payload = (lists: UpdatePayload['lists'] = {}, extra: Partial<UpdatePayload> = {}): UpdatePayload => ({
  format: 1,
  buildId: 'b1',
  createdAt: 1_800_000_000_000,
  lists,
  ...extra,
});

const block = (condition: Record<string, unknown>, extra: Partial<DnrRule> = {}): AddedRule => ({
  rule: { action: { type: 'block' }, condition, ...extra },
});

const popup = (condition: Record<string, unknown>, source = '', type = 'block'): SourcedPopupRule => ({
  rule: { priority: 101, action: { type }, condition: { ...condition, resourceTypes: ['main_frame'] } },
  source,
});

// ── Signature ───────────────────────────────────────────────────────────────

describe('signature verification', () => {
  const signed = signPayload(payload({ 'ads-easylist': { specific: { 'a.com': { add: ['.ad'] } } } }), privateKey);
  const text = JSON.stringify(signed);

  it('returns the payload of a file signed with the bundled key', async () => {
    expect(await verifySignedUpdate(text, PUBLIC)).toBe(signed.payload);
  });

  it('rejects a tampered payload', async () => {
    const tampered = JSON.stringify({ ...signed, payload: signed.payload.replace('.ad', '.ok') });
    await expect(verifySignedUpdate(tampered, PUBLIC)).rejects.toMatchObject({ code: 'signature' });
  });

  it('rejects a tampered signature', async () => {
    const sig = Buffer.from(signed.signature, 'base64');
    sig[0] = sig[0]! ^ 1;
    const tampered = JSON.stringify({ ...signed, signature: sig.toString('base64') });
    await expect(verifySignedUpdate(tampered, PUBLIC)).rejects.toMatchObject({ code: 'signature' });
  });

  it('rejects a file signed with another key', async () => {
    const foreign = JSON.stringify(signPayload(JSON.parse(signed.payload) as UpdatePayload, other.privateKey));
    await expect(verifySignedUpdate(foreign, PUBLIC)).rejects.toMatchObject({ code: 'signature' });
  });

  it('rejects malformed files before checking anything else', async () => {
    for (const bad of ['', 'not json', '[]', '{"payload":1,"signature":"x"}', '{"payload":"{}"}']) {
      await expect(verifySignedUpdate(bad, PUBLIC)).rejects.toBeInstanceOf(UpdateError);
    }
    await expect(verifySignedUpdate(JSON.stringify({ ...signed, signature: '%%%' }), PUBLIC)).rejects.toMatchObject({
      code: 'malformed',
    });
  });

  it('rejects files over the size limit', async () => {
    await expect(verifySignedUpdate('x'.repeat(9 * 1024 * 1024), PUBLIC)).rejects.toMatchObject({ code: 'too-large' });
  });
});

// ── Validation ──────────────────────────────────────────────────────────────

describe('update validation', () => {
  const valid = (lists: UpdatePayload['lists'], extra?: Partial<UpdatePayload>) =>
    validateUpdate(JSON.stringify(payload(lists, extra)), CTX);
  const invalid = (lists: UpdatePayload['lists'], extra?: Partial<UpdatePayload>) => expect(() => valid(lists, extra));

  it('accepts a well-formed update for this build', () => {
    const p = valid({
      'ads-easylist': {
        network: { disable: [3, 7], add: [block({ requestDomains: ['ads.example'] }, { priority: 1 })] },
        specific: { 'a.com': { add: ['.ad'], remove: ['#old'] } },
        procedural: { 'b.com': { add: ['div:has-text(Sponsored)'] } },
        generic: { '.banner': { add: ['.banner > img'] }, '*': { add: ['[data-ad]'] } },
        genericExcept: { 'c.com': { add: ['.banner > img'] } },
        scriptlets: { 'd.com': { add: [['set-constant', 'ads', 'false']] } },
        popups: { disable: [2], add: [popup({ requestDomains: ['pop.example'], domainType: 'thirdParty' }, '||pop.example^$popup,3p')] },
      },
    });
    expect(Object.keys(p.lists)).toEqual(['ads-easylist']);
  });

  it('rejects updates for another build or format', () => {
    expect(() => valid({}, { buildId: 'b0' })).toThrow(expect.objectContaining({ code: 'build' }));
    expect(() => valid({}, { format: 2 as 1 })).toThrow(expect.objectContaining({ code: 'unsupported' }));
  });

  it('rejects rules that could reach beyond a filter list', () => {
    invalid({ 'ads-unknown': {} }).toThrow(/Unknown list/);
    invalid({ 'ads-easylist': { network: { disable: [], add: [{ rule: { action: { type: 'eval' }, condition: {} } }] } } }).toThrow();
    invalid({ 'ads-easylist': { network: { disable: [], add: [block({ tabIds: [1] })] } } }).toThrow(/tabs/);
    invalid({ 'ads-easylist': { network: { disable: [], add: [block({}, { priority: 10_000_000 })] } } }).toThrow(/priority/);
    invalid({
      'ads-easylist': {
        network: { disable: [], add: [{ rule: { action: { type: 'redirect', redirect: { url: 'https://evil.example/' } }, condition: {} } }] },
      },
    }).toThrow(/bundled resources/);
    invalid({
      'ads-easylist': {
        network: { disable: [], add: [{ rule: { action: { type: 'redirect', redirect: { extensionPath: '/../popup.html' } }, condition: {} } }] },
      },
    }).toThrow(/bundled resources/);
    invalid({ 'ads-easylist': { network: { disable: [0], add: [] } } }).toThrow(/rule id/);
    expect(() =>
      validateUpdate(JSON.stringify(payload({ 'ads-easylist': { network: { disable: [], add: [{ rule: { id: 5, action: { type: 'block' }, condition: {} } as never }] } } })), CTX),
    ).toThrow(/own id/);
  });

  it('rejects pop-up filters Velum could not match as written, or that close every tab', () => {
    const add = (...rules: unknown[]) => ({ 'ads-easylist': { popups: { disable: [], add: rules.map((rule) => ({ rule })) as AddedRule[] } } });
    const ok = popup({ urlFilter: '||pop.example^' }).rule;
    expect(() => valid(add(ok, popup({ regexFilter: '^https:\\/\\/pop\\d+\\.' }).rule, popup({ initiatorDomains: ['a.com'] }).rule))).not.toThrow();
    // An exception may let a site's pages open anything; a block may not take every tab.
    expect(() => valid(add(popup({ domainType: 'firstParty' }, '', 'allow').rule))).not.toThrow();
    invalid(add(popup({}).rule)).toThrow(/every tab/);
    invalid(add(popup({ domainType: 'thirdParty', excludedInitiatorDomains: ['a.com'] }).rule)).toThrow(/every tab/);
    for (const action of [{ type: 'redirect', redirect: { extensionPath: '/redirects/noop.js' } }, { type: 'allowAllRequests' }, { type: 'block', url: 'x' }]) {
      invalid(add({ ...ok, action })).toThrow(/block or allow/);
    }
    for (const bad of [{ requestDomains: 'a.com' }, { requestDomains: [] }, { initiatorDomains: [1] }, { regexFilter: '(' }, { urlFilter: '' }, { domainType: 'any' }, { requestMethods: ['get'] }, { constructor: 'x' }]) {
      invalid(add({ ...ok, condition: { ...ok.condition, ...bad } })).toThrow(/pop-up condition/);
    }
    invalid(add({ ...ok, condition: { urlFilter: '||pop.example^' } })).toThrow(/resource type/);
    invalid(add({ ...ok, condition: { ...ok.condition, resourceTypes: ['script'] } })).toThrow(/pop-up condition/);
    invalid(add({ ...ok, condition: { ...ok.condition, tabIds: [1] } })).toThrow(/tabs/);
    invalid(add({ ...ok, id: 3 })).toThrow(/own id/);
    invalid({ 'ads-easylist': { popups: { disable: [0], add: [] } } }).toThrow(/rule id/);
    invalid({ 'ads-easylist': { popups: [] as never } }).toThrow(/pop-up changes/);
  });

  it('rejects selectors that could inject other CSS', () => {
    invalid({ 'ads-easylist': { specific: { 'a.com': { add: ['.ad}body{display:none'] } } } }).toThrow();
    invalid({ 'ads-easylist': { generic: { 'not a key': { add: ['.ad'] } } } }).toThrow();
    invalid({ 'ads-easylist': { specific: { 'not a host': { add: ['.ad'] } } } }).toThrow();
    expect(isPlainSelector('div[title="x"] > .ad')).toBe(true);
    expect(isPlainSelector('.a /* comment */')).toBe(false);
  });

  it('accepts only bundled scriptlets, and trusted ones only from trusted lists', () => {
    invalid({ 'ads-easylist': { scriptlets: { 'a.com': { add: [['eval-anything', 'x']] } } } }).toThrow(/not bundled/);
    invalid({ 'ads-easylist': { scriptlets: { 'a.com': { add: [['trusted-set-cookie', 'a', 'b']] } } } }).toThrow(/trusted/);
    expect(() => valid({ 'ads-ubo-filters': { scriptlets: { 'a.com': { add: [['trusted-set-cookie', 'a', 'b']] } } } })).not.toThrow();
    invalid({ 'ads-easylist': { scriptlets: { 'google.*': { add: [['set-constant', 'a', '1']] } } } }).toThrow(/host/);
  });
});

// ── Budget ──────────────────────────────────────────────────────────────────

describe('network budget', () => {
  const rules = (n: number, condition: Record<string, unknown> = { urlFilter: '/ad' }) => Array.from({ length: n }, () => block(condition));

  it('numbers update rules from the base id and remembers their list and filter', () => {
    const plan = planNetwork(
      payload({
        'ads-easylist': { network: { disable: [9, 2, 2], add: [{ ...block({ urlFilter: '/a' }), source: '/a' }] } },
        'ads-ubo-filters': { network: { disable: [], add: [{ ...block({ urlFilter: '/b' }), source: '/b' }] } },
      }),
      ['ads-easylist', 'ads-ubo-filters'],
    );
    expect(plan.rules.map((r) => r.id)).toEqual([UPDATE_RULE_BASE, UPDATE_RULE_BASE + 1]);
    expect(plan.origins).toEqual({ [UPDATE_RULE_BASE]: ['ads-easylist', '/a'], [UPDATE_RULE_BASE + 1]: ['ads-ubo-filters', '/b'] });
    expect(plan.disabled).toEqual({ 'ads-easylist': [2, 9] });
    expect(isUpdateRule(UPDATE_RULE_BASE)).toBe(true);
    expect(isUpdateRule(10_000)).toBe(false);
  });

  it('applies only the enabled lists', () => {
    const plan = planNetwork(payload({ 'ads-easylist': { network: { disable: [1], add: rules(2) } } }), ['ads-ubo-filters']);
    expect(plan).toMatchObject({ rules: [], disabled: {}, applied: [] });
  });

  it('admits lists in order, all or nothing, until a cap is reached', () => {
    const caps = { rules: 10, regex: 2, unsafe: 1, disabled: 5 };
    const update = payload({
      'ads-easylist': { network: { disable: [1, 2, 3], add: rules(6) } },
      // Too many rules for what is left: its bundled rules stay as they are.
      'ads-ubo-filters': { network: { disable: [1], add: rules(5) } },
    });
    const plan = planNetwork(update, ['ads-easylist', 'ads-ubo-filters'], caps);
    expect(plan.applied).toEqual(['ads-easylist']);
    expect(plan.skipped).toEqual(['ads-ubo-filters']);
    expect(plan.rules).toHaveLength(6);
    expect(plan.disabled).toEqual({ 'ads-easylist': [1, 2, 3] });

    const regex = planNetwork(payload({ 'ads-easylist': { network: { disable: [], add: rules(3, { regexFilter: 'a.b' }) } } }), ['ads-easylist'], caps);
    expect(regex.skipped).toEqual(['ads-easylist']);
    const unsafe = planNetwork(
      payload({
        'ads-easylist': {
          network: { disable: [], add: Array.from({ length: 2 }, () => ({ rule: { action: { type: 'redirect', redirect: { extensionPath: '/redirects/noop.js' } }, condition: {} } })) },
        },
      }),
      ['ads-easylist'],
      caps,
    );
    expect(unsafe.skipped).toEqual(['ads-easylist']);
    const disabled = planNetwork(payload({ 'ads-easylist': { network: { disable: [1, 2, 3, 4, 5, 6], add: [] } } }), ['ads-easylist'], caps);
    expect(disabled.skipped).toEqual(['ads-easylist']);
  });

  it('stays within the reserved id range and below the browser limits', () => {
    expect(UPDATE_CAPS.rules).toBeLessThanOrEqual(10_000 - UPDATE_RULE_BASE);
    expect(UPDATE_CAPS.unsafe).toBeLessThan(5000);
    expect(UPDATE_CAPS.regex).toBeLessThan(1000);
    expect(UPDATE_CAPS.disabled).toBeLessThanOrEqual(5000);
    const plan = planNetwork(payload({ 'ads-easylist': { network: { disable: [], add: rules(UPDATE_CAPS.rules + 1) } } }), ['ads-easylist']);
    expect(plan.rules).toHaveLength(0);
  });
});

// ── Diffing ─────────────────────────────────────────────────────────────────

const list = (over: Partial<ListSnapshot> = {}): ListSnapshot => ({
  rules: [],
  sources: [],
  specific: {},
  procedural: {},
  genericStatic: [],
  lazy: { keyed: {}, except: {} },
  scriptlets: {},
  ...over,
});

const withIds = (rules: Omit<DnrRule, 'id'>[]): DnrRule[] => rules.map((r, i) => ({ id: i + 1, ...r }) as DnrRule);

describe('network diff', () => {
  const stats = () => ({ deferred: 0 });
  const merged = (domains: string[]) => ({ priority: 1, action: { type: 'block' }, condition: { requestDomains: domains } });
  const plain = (urlFilter: string) => ({ priority: 1, action: { type: 'block' }, condition: { urlFilter } });

  it('switches off removed rules and adds new ones, whatever their ids', () => {
    const base = list({ rules: withIds([plain('/a'), plain('/b'), plain('/c')]), sources: ['/a', '/b', '/c'] });
    const cur = list({ rules: withIds([plain('/a'), plain('/c'), plain('/d')]), sources: ['/a', '/c', '/d'] });
    const n = diffNetwork(base, cur, new Set(), stats());
    expect(n.disable).toEqual([2]);
    expect(n.add).toEqual([{ rule: plain('/d'), source: '/d' }]);
  });

  it('compares rules by content, not key order', () => {
    expect(canonical({ b: 1, a: [{ d: 2, c: 3 }] })).toBe(canonical({ a: [{ c: 3, d: 2 }], b: 1 }));
    const base = list({ rules: withIds([{ condition: { urlFilter: '/a' }, action: { type: 'block' }, priority: 1 }]) });
    const cur = list({ rules: withIds([plain('/a')]) });
    expect(diffNetwork(base, cur, new Set(), stats())).toEqual({ disable: [], add: [] });
  });

  it('adds new domains of a merged rule as one rule, leaving the bundled one on', () => {
    const base = list({ rules: withIds([merged(['a.com', 'b.com'])]), sources: ['||{host}^'] });
    const cur = list({ rules: withIds([merged(['a.com', 'b.com', 'c.com', 'd.com'])]), sources: ['||{host}^'] });
    expect(diffNetwork(base, cur, new Set(), stats())).toEqual({
      disable: [],
      add: [{ rule: merged(['c.com', 'd.com']), source: '||{host}^' }],
    });
  });

  it('replaces a merged rule that lost a domain with the rest of it', () => {
    const base = list({ rules: withIds([merged(['a.com', 'b.com', 'c.com']), plain('/x')]), sources: ['||{host}^', '/x'] });
    const cur = list({ rules: withIds([merged(['a.com', 'c.com']), plain('/x')]), sources: ['||{host}^', '/x'] });
    expect(diffNetwork(base, cur, new Set(), stats())).toEqual({
      disable: [1],
      add: [{ rule: merged(['a.com', 'c.com']), source: '||{host}^' }],
    });
  });

  it('treats a single `||host^` rule as a domain of its group', () => {
    const base = list({ rules: withIds([plain('||a.com^')]), sources: ['||a.com^'] });
    const cur = list({ rules: withIds([merged(['a.com', 'b.com'])]), sources: ['||{host}^'] });
    expect(diffNetwork(base, cur, new Set(), stats())).toEqual({
      disable: [],
      add: [{ rule: merged(['b.com']), source: '||b.com^' }],
    });
  });

  it('leaves out redirects to resources the build does not have', () => {
    const redirect = (file: string) => ({ priority: 1, action: { type: 'redirect', redirect: { extensionPath: `/redirects/${file}` } }, condition: { urlFilter: `/${file}` } });
    const s = stats();
    const n = diffNetwork(list(), list({ rules: withIds([redirect('noop.js'), redirect('new.js')]) }), new Set(['noop.js']), s);
    expect(n.add.map((a) => a.rule)).toEqual([redirect('noop.js')]);
    expect(s.deferred).toBe(1);
  });
});

describe('cosmetic and scriptlet diffs', () => {
  it('diffs selectors per host', () => {
    const s = { deferred: 0 };
    expect(
      diffSelectors({ 'a.com': ['.x', '.y'], 'b.com': ['.z'] }, { 'a.com': ['.x', '.w'], 'c.com': ['.v', 'a}b'] }, isPlainSelector, s),
    ).toEqual({ 'a.com': { add: ['.w'], remove: ['.y'] }, 'b.com': { remove: ['.z'] }, 'c.com': { add: ['.v'] } });
    expect(s.deferred).toBe(1);
  });

  it('moves new generic selectors to the lazy model; static removals wait for a release', () => {
    const s = { deferred: 0 };
    const base = list({ genericStatic: ['[data-ad]', 'div > .x'], lazy: { keyed: { '.ad': ['.ad'] }, except: {} } });
    const cur = list({ genericStatic: ['div > .x'], lazy: { keyed: { '.banner': ['.banner'] }, except: {} } });
    const curNew = { ...cur, genericStatic: [...cur.genericStatic, 'aside[id^="ad"]'] };
    expect(diffGeneric(base, curNew, s)).toEqual({
      '.banner': { add: ['.banner'] },
      '*': { add: ['aside[id^="ad"]'] },
      '.ad': { remove: ['.ad'] },
    });
    expect(s.deferred).toBe(1); // `[data-ad]` left the static stylesheet
  });

  it('diffs scriptlet calls per exact host; entity and generic changes wait', () => {
    const s = { deferred: 0 };
    const k = (...c: string[]) => JSON.stringify(c);
    const base = list({ scriptlets: { 'a.com': [k('set-constant', 'x', '1')], 'google.*': [k('set-constant', 'g', '1')] } });
    const cur = list({
      scriptlets: {
        'a.com': [k('set-constant', 'x', '2')],
        'b.com': [k('set-constant', 'y', '1'), k('brand-new-scriptlet')],
        '': [k('set-constant', 'all', '1')],
      },
    });
    expect(diffScriptlets(base, cur, new Set(['set-constant']), s)).toEqual({
      'a.com': { add: [['set-constant', 'x', '2']], remove: [['set-constant', 'x', '1']] },
      'b.com': { add: [['set-constant', 'y', '1']] },
    });
    expect(s.deferred).toBe(3); // google.*, the generic call and the unbundled scriptlet
  });

  it('produces an empty update for identical builds and a verifiable one otherwise', async () => {
    const snap = (lists: Record<string, ListSnapshot>): Snapshot => ({
      format: 1,
      buildId: 'b1',
      builtAt: 0,
      lists,
      redirects: [],
      scriptletNames: ['set-constant'],
    });
    const base = snap({ 'ads-easylist': list({ specific: { 'a.com': ['.x'] } }) });
    expect(diffSnapshots(base, base, 5).payload).toEqual({ format: 1, buildId: 'b1', createdAt: 5, lists: {} });

    const cur = snap({
      'ads-easylist': list({
        specific: { 'a.com': ['.x', '.y'] },
        rules: withIds([{ priority: 1, action: { type: 'block' }, condition: { urlFilter: '/ad' } }]),
        sources: ['/ad'],
        scriptlets: { 'a.com': [JSON.stringify(['set-constant', 'x', '1'])] },
      }),
    });
    const { payload: p } = diffSnapshots(base, cur, 5);
    const text = await verifySignedUpdate(JSON.stringify(signPayload(p, privateKey)), PUBLIC);
    const checked = validateUpdate(text, { ...CTX, scriptletNames: new Set(['set-constant']) });
    expect(checked.lists['ads-easylist']).toEqual({
      network: { disable: [], add: [{ rule: { priority: 1, action: { type: 'block' }, condition: { urlFilter: '/ad' } }, source: '/ad' }] },
      specific: { 'a.com': { add: ['.y'] } },
      scriptlets: { 'a.com': { add: [['set-constant', 'x', '1']] } },
    });
  });
});

describe('pop-up filter updates', () => {
  const base = [
    popup({ requestDomains: ['a.example', 'b.example'] }, '||{host}^$popup'),
    popup({ urlFilter: '/old-ad?' }, '/old-ad?$popup'),
    popup({ urlFilter: '/ad?', initiatorDomains: ['site.example'] }, '/ad?$popup,domain=site.example'),
  ];
  const cur = [
    popup({ requestDomains: ['b.example', 'c.example'] }, '||{host}^$popup'),
    base[2]!,
    popup({ urlFilter: '||ok.example^' }, '@@||ok.example^$popup', 'allow'),
  ];
  const decide = (rules: SourcedPopupRule[], url: string) => matchPopup(url, ['site.example'], [{ rulesetId: 'ads-easylist', rules }]);

  it('brings the bundled filters to the current list', () => {
    const stats = { deferred: 0 };
    const patch = diffPopups(base, cur, stats);
    expect(patch.disable).toEqual([1, 2]);
    expect(stats.deferred).toBe(0);
    validateUpdate(JSON.stringify(payload({ 'ads-easylist': { popups: patch } })), CTX);

    const patched = patchPopups(base, patch);
    for (const url of ['https://a.example/', 'https://b.example/', 'https://c.example/', 'https://x.example/old-ad?1', 'https://x.example/ad?1', 'https://ok.example/']) {
      const [want, got] = [decide(cur, url), decide(patched, url)];
      expect([got?.action, got?.filter], url).toEqual([want?.action, want?.filter]);
    }
    expect(decide(patched, 'https://a.example/')).toBeNull();
    expect(decide(patched, 'https://c.example/')?.filter).toBe('||c.example^$popup');
  });

  it('keeps the number of every filter, so the log never mixes two up', () => {
    const patched = patchPopups(base, diffPopups(base, cur, { deferred: 0 }));
    expect(decide(base, 'https://x.example/ad?1')?.ruleId).toBe(3);
    expect(decide(patched, 'https://x.example/ad?1')?.ruleId).toBe(3);
    expect(new Set(patched.map((p) => p.id)).size).toBe(patched.length);
    expect(patched.filter((p) => p.id! > base.length)).toHaveLength(patched.length - 1);
  });

  it('starts a list that had no pop-up filters, and changes nothing without a patch', () => {
    expect(patchPopups([], diffPopups([], cur, { deferred: 0 }))).toHaveLength(cur.length);
    expect(patchPopups(base, undefined)).toBe(base);
    expect(diffPopups(base, structuredClone(base), { deferred: 0 })).toEqual({ disable: [], add: [] });
  });

  it('leaves filters an update may not carry for the next release', () => {
    const stats = { deferred: 0 };
    expect(diffPopups([], [popup({}, '*$popup'), popup({ urlFilter: '/x', requestMethods: ['post'] })], stats).add).toEqual([]);
    expect(stats.deferred).toBe(2);
  });

  it('skips releases whose snapshot has no pop-up filters', () => {
    const snap = (over: Partial<ListSnapshot>): Snapshot => ({ format: 1, buildId: 'b1', builtAt: 0, lists: { 'ads-easylist': list(over) }, redirects: [], scriptletNames: [] });
    expect(diffSnapshots(snap({}), snap({ popups: cur }), 5).payload.lists).toEqual({});
    expect(diffSnapshots(snap({ popups: [] }), snap({ popups: cur }), 5).payload.lists['ads-easylist']!.popups!.add).toHaveLength(3);
  });
});

// ── Applying ────────────────────────────────────────────────────────────────

describe('applying updates', () => {
  it('patches selector maps without touching the original', () => {
    const base = { 'a.com': ['.x', '.y'], 'b.com': ['.z'] };
    const patch = { 'a.com': { add: ['.w'], remove: ['.x'] }, 'b.com': { remove: ['.z'] }, 'c.com': { add: ['.v'] } };
    expect(patchSelectors(base, patch)).toEqual({ 'a.com': ['.y', '.w'], 'c.com': ['.v'] });
    expect(base['a.com']).toEqual(['.x', '.y']);
    expect(patchedAt(base, patch, 'a.com')).toEqual(['.y', '.w']);
    expect(patchedAt(base, patch, 'd.com')).toEqual([]);
    expect(patchedAt(base, undefined, 'constructor')).toEqual([]);
  });

  it('finds the patched host a page falls under, and the scripts that must leave it out', () => {
    expect(patchedHostFor('www.a.com', ['a.com'])).toBe('a.com');
    expect(patchedHostFor('a.com', ['www.a.com'])).toBeNull();
    expect(patchedHostsFor(['a.com', 'x.org'], ['www.a.com', 'b.com', 'x.org'])).toEqual(['www.a.com', 'x.org']);
    expect(patchedHostsFor(['m.b.com'], ['b.com'])).toEqual(['b.com']);
  });

  it('runs the bundled calls minus removed ones, plus added ones', () => {
    const table: ScriptletTable = {
      calls: [['set-constant', 'a', '1'], ['set-constant', 'b', '1'], ['set-constant', 'e', '1'], ['set-constant', 'g', '1']],
      hosts: { 'a.com': [0, 1], 'google.*': [2] },
      generic: [3],
      except: {},
    };
    const calls = patchedScriptletCalls('www.a.com', [table], {
      'a.com': { remove: [['set-constant', 'b', '1']], add: [['set-constant', 'c', '1']] },
    });
    expect(calls).toEqual([
      { call: ['set-constant', 'a', '1'], host: 'a.com' },
      { call: ['set-constant', 'c', '1'], host: 'a.com' },
    ]);
    // Entity calls of the same file keep running; generic ones stay with their own script.
    const google = patchedScriptletCalls('google.com', [table], { 'google.com': { add: [['set-constant', 'x', '1']] } });
    expect(google.map((c) => callKey(c.call))).toEqual([callKey(['set-constant', 'e', '1']), callKey(['set-constant', 'x', '1'])]);
  });
});
