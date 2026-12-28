/**
 * Filter updates between releases: the model shared by the update compiler
 * (`scripts/updates.ts`), the background and the dashboard.
 *
 * Each release bundles compiled lists under a build id (a hash of the
 * generated files). A scheduled job compiles the current upstream lists, diffs
 * them against that build and publishes the difference as one signed static
 * file, `<buildId>.json`. The extension downloads it, checks the Ed25519
 * signature against the public key bundled with the release, validates every
 * field, and only then applies it:
 *
 * - network: bundled static rules that changed are switched off
 *   (`updateStaticRules`) and new or changed rules are added as dynamic rules
 *   (ids `UPDATE_RULE_BASE`…), within `UPDATE_CAPS`;
 * - element hiding: site-specific, procedural and lazily applied generic
 *   selectors are patched per host or key;
 * - scriptlets: calls are added or removed per exact host; the code that runs
 *   them is always the bundled AdGuard Scriptlets implementation;
 * - pop-up filters (`$popup`): added or left out in the list's
 *   `popups/<rulesetId>.json`, which the background matches itself.
 *
 * Changes that cannot be expressed this way (generic selectors removed from the
 * static stylesheet, scriptlets on `entity.*` hosts, on every site or for the
 * frames inside a site (`host>>`), list-wide `$generichide` / `$elemhide` sites)
 * wait for the next release.
 */
import type { PopupRule, SourcedPopupRule } from './popups-core';
import { scriptletCallsFor, scriptletHostKeys, type ScriptletCall, type ScriptletTable } from './page-activity-core';
import { isTrustedOnly } from './scriptlet-calls';

export type { ScriptletCall };

/** Version of the update file format; files with another version are ignored. */
export const UPDATE_FORMAT = 1;
/** Dynamic rule ids `UPDATE_RULE_BASE..UPDATE_RULE_END - 1` hold updated list rules. */
export const UPDATE_RULE_BASE = 1000;
export const UPDATE_RULE_END = 10_000;
/**
 * Most an update may use of the browser's dynamic-rule limits (30,000 rules,
 * 5,000 of them redirect or header rules, 1,000 regex rules) and of the 5,000
 * static rules that may be switched off. The rest is left for Velum's own
 * rules and the user's filters.
 */
export const UPDATE_CAPS = { rules: 5000, regex: 100, unsafe: 1000, disabled: 4000 } as const;
export type UpdateCaps = { [K in keyof typeof UPDATE_CAPS]: number };
/** Largest update file the extension accepts. */
export const MAX_UPDATE_BYTES = 8 * 1024 * 1024;
/** Priority of the user's own overrides (`USER_PRIORITY` in `dnr.ts`); list rules stay below Velum's levels. */
const MAX_LIST_PRIORITY = 10_000_000 - 2;

// ── File format ─────────────────────────────────────────────────────────────

/** A DNR rule without its id (ids are assigned when the update is applied). */
export interface NetRule {
  priority?: number;
  action: { type: string; [k: string]: unknown };
  condition: { [k: string]: unknown };
}

export interface AddedRule {
  rule: NetRule;
  /** Source filter text (`{host}` stands for the matched domain in merged rules). */
  source?: string;
}

export interface NetworkPatch {
  /** Ids of bundled static rules of the list to switch off. */
  disable: number[];
  /** Rules to add as dynamic rules. */
  add: AddedRule[];
}

/** host or key → selectors to add and to remove. */
export type SelectorPatch = Record<string, { add?: string[]; remove?: string[] }>;

/** host → scriptlet calls to add and to remove (exact hosts only). */
export type ScriptletPatch = Record<string, { add?: ScriptletCall[]; remove?: ScriptletCall[] }>;

export interface ListPatch {
  network?: NetworkPatch;
  /** `cosmetic/<rulesetId>.json`: site-specific hiding. */
  specific?: SelectorPatch;
  /** `cosmetic/<rulesetId>.procedural.json`. */
  procedural?: SelectorPatch;
  /** `cosmetic/<rulesetId>.generic.json` `keyed`: lazily applied generic hiding. */
  generic?: SelectorPatch;
  /** `cosmetic/<rulesetId>.generic.json` `except`: generic selectors lifted per site. */
  genericExcept?: SelectorPatch;
  scriptlets?: ScriptletPatch;
  /** `popups/<rulesetId>.json`: `disable` holds 1-based places in the file. */
  popups?: NetworkPatch;
}

export interface UpdatePayload {
  format: typeof UPDATE_FORMAT;
  /** Build the update applies to (`BUILD_ID`). */
  buildId: string;
  /** When the update was compiled (ms epoch); a client never goes back to an older one. */
  createdAt: number;
  /** rulesetId → changes. */
  lists: Record<string, ListPatch>;
}

/** The published file: the payload exactly as signed, and its signature. */
export interface SignedUpdate {
  /** `JSON.stringify(UpdatePayload)`; the signature covers its UTF-8 bytes. */
  payload: string;
  /** Ed25519 signature, base64. */
  signature: string;
}

export class UpdateError extends Error {
  constructor(
    readonly code: 'malformed' | 'signature' | 'unsupported' | 'build' | 'stale' | 'too-large',
    message: string,
  ) {
    super(message);
  }
}

// ── Signature ───────────────────────────────────────────────────────────────

export function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Checks the signature of a published update file with the bundled public key
 * (32-byte raw Ed25519, base64) and returns the signed payload text. Throws
 * `UpdateError` when the file is malformed or the signature does not verify.
 */
export async function verifySignedUpdate(text: string, publicKey: string, subtle: SubtleCrypto = crypto.subtle): Promise<string> {
  if (text.length > MAX_UPDATE_BYTES) throw new UpdateError('too-large', 'The update file is too large');
  let envelope: unknown;
  try {
    envelope = JSON.parse(text);
  } catch {
    throw new UpdateError('malformed', 'The update file is not valid JSON');
  }
  if (!isRecord(envelope) || typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string') {
    throw new UpdateError('malformed', 'The update file has no payload or signature');
  }
  let key: CryptoKey;
  try {
    key = await subtle.importKey('raw', fromBase64(publicKey), { name: 'Ed25519' }, false, ['verify']);
  } catch {
    throw new UpdateError('unsupported', 'This browser cannot check Ed25519 signatures');
  }
  let signature: Uint8Array<ArrayBuffer>;
  try {
    signature = fromBase64(envelope.signature);
  } catch {
    throw new UpdateError('malformed', 'The signature is not valid base64');
  }
  const ok = await subtle
    .verify({ name: 'Ed25519' }, key, signature, new TextEncoder().encode(envelope.payload))
    .catch(() => false);
  if (!ok) throw new UpdateError('signature', 'The update signature does not match');
  return envelope.payload;
}

// ── Validation ──────────────────────────────────────────────────────────────

export interface ValidationContext {
  buildId: string;
  /** Rulesets of this build. */
  rulesets: ReadonlySet<string>;
  /** Rulesets of lists trusted with `trusted-*` scriptlets. */
  trusted: ReadonlySet<string>;
  /** Scriptlet names the bundled runners implement (`scriptlets/lib/index.json`). */
  scriptletNames: ReadonlySet<string>;
}

const HOST_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const KEY_RE = /^(?:[.#]-?[A-Za-z_][\w-]*|\*)$/;
const REDIRECT_PATH_RE = /^\/redirects\/[\w.-]+$/;
const ACTIONS = new Set(['block', 'allow', 'allowAllRequests', 'redirect', 'upgradeScheme', 'modifyHeaders']);
const MAX_SELECTOR = 4096;

/**
 * A plain hiding selector that cannot close the rule it is put in
 * (`<selector>{display:none!important}`), so it can never inject other CSS.
 */
export const isPlainSelector = (s: string) =>
  s.length > 0 && s.length <= MAX_SELECTOR && !/[{}]|\/\*|<\/?style/i.test(s);

function fail(message: string): never {
  throw new UpdateError('malformed', message);
}

export function validateRule(r: unknown): NetRule {
  if (!isRecord(r) || !isRecord(r.action) || !isRecord(r.condition)) fail('A rule has no action or condition');
  if ('id' in r) fail('A rule carries its own id');
  const type = r.action.type;
  if (typeof type !== 'string' || !ACTIONS.has(type)) fail(`Unsupported rule action ${String(type)}`);
  if (r.priority !== undefined && (!Number.isInteger(r.priority) || (r.priority as number) < 1 || (r.priority as number) > MAX_LIST_PRIORITY)) {
    fail('A rule priority is out of range');
  }
  if ('tabIds' in r.condition || 'excludedTabIds' in r.condition) fail('A rule targets tabs');
  if (type === 'redirect') {
    const redirect = r.action.redirect;
    if (!isRecord(redirect)) fail('A redirect rule has no target');
    const keys = Object.keys(redirect);
    const ok =
      (keys.length === 1 && typeof redirect.extensionPath === 'string' && REDIRECT_PATH_RE.test(redirect.extensionPath)) ||
      (keys.length === 1 && isRecord(redirect.transform));
    if (!ok) fail('A redirect rule leaves the bundled resources');
  }
  return r as unknown as NetRule;
}

const isText = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= MAX_SELECTOR;
const isDomainList = (v: unknown) => Array.isArray(v) && v.length > 0 && v.every(isText);

function isRegex(v: unknown): boolean {
  if (!isText(v)) return false;
  try {
    new RegExp(v as string);
    return true;
  } catch {
    return false;
  }
}

/** Conditions a pop-up filter may have, all of which `matchesCondition` checks. */
const POPUP_CONDITIONS: Record<string, (v: unknown) => boolean> = {
  resourceTypes: (v) => Array.isArray(v) && v.length === 1 && v[0] === 'main_frame',
  urlFilter: isText,
  regexFilter: isRegex,
  isUrlFilterCaseSensitive: (v) => typeof v === 'boolean',
  domainType: (v) => v === 'firstParty' || v === 'thirdParty',
  requestDomains: isDomainList,
  excludedRequestDomains: isDomainList,
  initiatorDomains: isDomainList,
  excludedInitiatorDomains: isDomainList,
};
/** Conditions that say which tabs a filter is about; one that blocks needs at least one of them. */
const POPUP_TARGETS = ['urlFilter', 'regexFilter', 'requestDomains', 'initiatorDomains'];

/**
 * Validates a pop-up filter. Velum matches these itself, so unlike with DNR no
 * browser check follows: anything it would not understand is rejected, and so
 * is a filter that would close every tab.
 */
export function validatePopupRule(r: unknown): PopupRule {
  const { action, condition } = validateRule(r);
  if ((action.type !== 'block' && action.type !== 'allow') || Object.keys(action).length !== 1) fail('A pop-up filter does more than block or allow');
  for (const [key, value] of Object.entries(condition)) {
    if (!Object.hasOwn(POPUP_CONDITIONS, key) || !POPUP_CONDITIONS[key]!(value)) fail(`Unsupported pop-up condition ${key}`);
  }
  if (!('resourceTypes' in condition)) fail('A pop-up filter has no resource type');
  if (action.type === 'block' && !POPUP_TARGETS.some((k) => k in condition)) fail('A pop-up filter matches every tab');
  return r as PopupRule;
}

/** Validates changes to a list's rules; `check` takes each added rule. */
function validateRulePatch(v: unknown, check: (r: unknown) => unknown, what: string): void {
  if (!isRecord(v) || !Array.isArray(v.disable) || !Array.isArray(v.add)) fail(`Invalid ${what} changes`);
  if (!v.disable.every((id) => Number.isInteger(id) && (id as number) > 0)) fail('Invalid rule id');
  for (const a of v.add) {
    if (!isRecord(a)) fail('Invalid added rule');
    check(a.rule);
    if (a.source !== undefined && typeof a.source !== 'string') fail('Invalid rule source');
  }
}

function validateStrings(v: unknown, check: (s: string) => boolean, what: string): string[] {
  if (!Array.isArray(v) || !v.every((s) => typeof s === 'string' && check(s))) fail(`Invalid ${what}`);
  return v as string[];
}

function validateSelectorPatch(v: unknown, keyOk: (k: string) => boolean, selectorOk: (s: string) => boolean, what: string): SelectorPatch {
  if (!isRecord(v)) fail(`Invalid ${what}`);
  for (const [key, entry] of Object.entries(v)) {
    if (!keyOk(key) || !isRecord(entry)) fail(`Invalid ${what} entry ${key}`);
    if (entry.add !== undefined) validateStrings(entry.add, selectorOk, what);
    if (entry.remove !== undefined) validateStrings(entry.remove, selectorOk, what);
  }
  return v as SelectorPatch;
}

const isSiteKey = (k: string) => HOST_RE.test(k) || /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.\*$/.test(k);
const isProcedural = (s: string) => s.length > 0 && s.length <= MAX_SELECTOR;

function validateCalls(v: unknown, rulesetId: string, ctx: ValidationContext): ScriptletCall[] {
  if (!Array.isArray(v)) fail('Invalid scriptlet calls');
  for (const call of v) {
    if (!Array.isArray(call) || !call.length || !call.every((a) => typeof a === 'string')) fail('Invalid scriptlet call');
    const name = call[0] as string;
    if (!ctx.scriptletNames.has(name)) fail(`Scriptlet ${name} is not bundled`);
    if (isTrustedOnly(name) && !ctx.trusted.has(rulesetId)) fail(`Scriptlet ${name} needs a trusted list`);
  }
  return v as ScriptletCall[];
}

/**
 * Validates a verified payload for this build. Any field out of shape rejects
 * the whole update: nothing of a malformed file is applied.
 */
export function validateUpdate(text: string, ctx: ValidationContext): UpdatePayload {
  let p: unknown;
  try {
    p = JSON.parse(text);
  } catch {
    fail('The payload is not valid JSON');
  }
  if (!isRecord(p)) fail('The payload is not an object');
  if (p.format !== UPDATE_FORMAT) throw new UpdateError('unsupported', `Unsupported update format ${String(p.format)}`);
  if (p.buildId !== ctx.buildId) throw new UpdateError('build', 'The update is for another build');
  if (typeof p.createdAt !== 'number' || !Number.isFinite(p.createdAt)) fail('The payload has no creation time');
  if (!isRecord(p.lists)) fail('The payload has no lists');
  for (const [rulesetId, patch] of Object.entries(p.lists)) {
    if (!ctx.rulesets.has(rulesetId)) fail(`Unknown list ${rulesetId}`);
    if (!isRecord(patch)) fail(`Invalid changes for ${rulesetId}`);
    if (patch.network !== undefined) validateRulePatch(patch.network, validateRule, 'network');
    if (patch.popups !== undefined) validateRulePatch(patch.popups, validatePopupRule, 'pop-up');
    if (patch.specific !== undefined) validateSelectorPatch(patch.specific, isSiteKey, isPlainSelector, 'site-specific hiding');
    if (patch.procedural !== undefined) validateSelectorPatch(patch.procedural, isSiteKey, isProcedural, 'procedural hiding');
    if (patch.generic !== undefined) validateSelectorPatch(patch.generic, (k) => KEY_RE.test(k), isPlainSelector, 'generic hiding');
    if (patch.genericExcept !== undefined) validateSelectorPatch(patch.genericExcept, isSiteKey, isPlainSelector, 'generic exceptions');
    if (patch.scriptlets !== undefined) {
      if (!isRecord(patch.scriptlets)) fail('Invalid scriptlet changes');
      for (const [host, entry] of Object.entries(patch.scriptlets)) {
        if (!HOST_RE.test(host) || !isRecord(entry)) fail(`Invalid scriptlet host ${host}`);
        if (entry.add !== undefined) validateCalls(entry.add, rulesetId, ctx);
        if (entry.remove !== undefined) validateCalls(entry.remove, rulesetId, ctx);
      }
    }
  }
  return p as unknown as UpdatePayload;
}

// ── Network budget ──────────────────────────────────────────────────────────

export type DynamicRule = NetRule & { id: number };

export interface NetworkPlan {
  /** Dynamic rules to install, ids from `UPDATE_RULE_BASE`. */
  rules: DynamicRule[];
  /** rulesetId → bundled rule ids to switch off. */
  disabled: Record<string, number[]>;
  /** Dynamic rule id → [rulesetId, source filter]. */
  origins: Record<number, [string, string]>;
  /** Lists whose network changes are applied. */
  applied: string[];
  /** Lists whose network changes did not fit the caps (their bundled rules stay as they are). */
  skipped: string[];
}

const isUnsafe = (r: NetRule) => r.action.type === 'redirect' || r.action.type === 'modifyHeaders';

/** What a list's network changes cost against each cap. */
export function networkCost(n: NetworkPatch): UpdateCaps {
  return {
    rules: n.add.length,
    regex: n.add.filter((a) => typeof a.rule.condition.regexFilter === 'string').length,
    unsafe: n.add.filter((a) => isUnsafe(a.rule)).length,
    disabled: n.disable.length,
  };
}

/**
 * Plans the network changes of the enabled lists, in the given (catalogue)
 * order. A list's changes are all-or-nothing: if they do not fit what is left
 * of the caps, its bundled rules stay as they are and later lists may still fit.
 */
export function planNetwork(
  update: UpdatePayload | null,
  enabledInOrder: readonly string[],
  caps: UpdateCaps = UPDATE_CAPS,
): NetworkPlan {
  const plan: NetworkPlan = { rules: [], disabled: {}, origins: {}, applied: [], skipped: [] };
  if (!update) return plan;
  const left = { ...caps };
  const maxRules = Math.min(caps.rules, UPDATE_RULE_END - UPDATE_RULE_BASE);
  left.rules = maxRules;
  for (const rulesetId of enabledInOrder) {
    const n = update.lists[rulesetId]?.network;
    if (!n || (!n.add.length && !n.disable.length)) continue;
    const cost = networkCost(n);
    if ((Object.keys(cost) as (keyof UpdateCaps)[]).some((k) => cost[k] > left[k])) {
      plan.skipped.push(rulesetId);
      continue;
    }
    for (const k of Object.keys(cost) as (keyof UpdateCaps)[]) left[k] -= cost[k];
    if (n.disable.length) plan.disabled[rulesetId] = [...new Set(n.disable)].sort((a, b) => a - b);
    for (const a of n.add) {
      const id = UPDATE_RULE_BASE + plan.rules.length;
      plan.rules.push({ ...a.rule, id });
      plan.origins[id] = [rulesetId, a.source ?? ''];
    }
    plan.applied.push(rulesetId);
  }
  return plan;
}

export const isUpdateRule = (ruleId: number) => ruleId >= UPDATE_RULE_BASE && ruleId < UPDATE_RULE_END;

// ── Element hiding ──────────────────────────────────────────────────────────

/** Applies a selector patch to a host (or key) → selectors map; returns a new map. */
export function patchSelectors(base: Record<string, string[]>, patch: SelectorPatch | undefined): Record<string, string[]> {
  if (!patch || !Object.keys(patch).length) return base;
  const out = { ...base };
  for (const [key, { add = [], remove = [] }] of Object.entries(patch)) {
    const drop = new Set(remove);
    const next = [...new Set([...(out[key] ?? []).filter((s) => !drop.has(s)), ...add])];
    if (next.length) out[key] = next;
    else delete out[key];
  }
  return out;
}

/** Selectors under one host or key of a map, with a patch applied. */
export function patchedAt(base: Record<string, string[]>, patch: SelectorPatch | undefined, key: string): string[] {
  const own = Object.hasOwn(base, key) ? base[key]! : [];
  const change = patch && Object.hasOwn(patch, key) ? patch[key]! : undefined;
  if (!change) return own;
  const drop = new Set(change.remove ?? []);
  return [...new Set([...own.filter((s) => !drop.has(s)), ...(change.add ?? [])])];
}

/** Whether a patch adds anything (used to look at lists the bundle has nothing for). */
export const patchAdds = (patch: SelectorPatch | undefined) =>
  !!patch && Object.values(patch).some((e) => (e.add?.length ?? 0) > 0);

// ── Pop-up filters ──────────────────────────────────────────────────────────

/** A list's pop-up filters with a patch applied; each keeps its own number, whatever was left out before it. */
export function patchPopups(base: SourcedPopupRule[], patch: NetworkPatch | undefined): SourcedPopupRule[] {
  if (!patch) return base;
  const off = new Set(patch.disable);
  const added = patch.add.map(({ rule, source }) => ({ rule, source: source ?? '' }));
  return [...base, ...added].map((entry, i) => ({ ...entry, id: i + 1 })).filter(({ id }) => id > base.length || !off.has(id));
}

// ── Scriptlets ──────────────────────────────────────────────────────────────

export const callKey = (call: ScriptletCall) => JSON.stringify(call);

/** Hosts a list's scriptlet patch touches. */
export const patchedScriptletHosts = (patch: ScriptletPatch | undefined): string[] =>
  patch ? Object.keys(patch).sort() : [];

/** The patched host a page falls under (the host or a parent domain), if any. */
export function patchedHostFor(hostname: string, patched: readonly string[]): string | null {
  if (!patched.length) return null;
  const set = new Set(patched);
  return scriptletHostKeys(hostname).find((k) => set.has(k)) ?? null;
}

const isSubdomainOf = (host: string, parent: string) => host === parent || host.endsWith(`.${parent}`);

/**
 * Patched hosts a registered script must leave out: those that are one of
 * its hosts, a subdomain or a parent of one. On those pages the background
 * injects the list's calls itself, with the patch applied.
 */
export function patchedHostsFor(regHosts: readonly string[], patched: readonly string[]): string[] {
  return patched.filter((p) => regHosts.some((h) => isSubdomainOf(p, h) || isSubdomainOf(h, p)));
}

/**
 * The scriptlet calls of a list that run on `hostname` when it falls under a
 * patched host: every site call from the list's bundled tables (generic calls
 * stay with their own registered script), minus removed calls, plus added
 * ones. Each call keeps the host key it is filed under.
 */
export function patchedScriptletCalls(
  hostname: string,
  tables: readonly ScriptletTable[],
  patch: ScriptletPatch,
): { call: ScriptletCall; host: string }[] {
  const out = new Map<string, { call: ScriptletCall; host: string }>();
  const removed = (host: string, call: ScriptletCall) => patch[host]?.remove?.some((c) => callKey(c) === callKey(call)) ?? false;
  for (const table of tables) {
    for (const { call, host } of scriptletCallsFor(table, hostname)) {
      if (host === null || removed(host, call) || out.has(callKey(call))) continue;
      out.set(callKey(call), { call, host });
    }
  }
  for (const host of scriptletHostKeys(hostname)) {
    for (const call of patch[host]?.add ?? []) if (!out.has(callKey(call))) out.set(callKey(call), { call, host });
  }
  return [...out.values()];
}
