/**
 * Firefox network backend: blocking `webRequest`.
 *
 * Gives the background the part of the `declarativeNetRequest` API that
 * Velum uses (`net.ts` picks it on Firefox) and applies the rules itself in
 * blocking `webRequest` listeners, with the semantics in `webrequest-core.ts`.
 * Every rule builder, id range and priority therefore works as on Chromium.
 *
 * State:
 * - static rulesets: the build's `rulesets/<id>.json`, enabled per the
 *   user's lists; which are enabled and which of their rules are switched off
 *   (filter updates) persist in `storage.local` (`webRequestState`);
 * - dynamic rules persist in `storage.local` (`webRequestRules`);
 * - session rules live in `storage.session` (`webRequestSession`);
 * - matched rules (for `getMatchedRules`: request log, counters, Fix this
 *   site) and the per-frame `allowAllRequests` stay in memory.
 *
 * CNAME uncloaking: a request that goes ahead is checked once more under the
 * canonical name of its host (`dns.resolve`), see `webrequest-core.ts`.
 * Canonical names are cached in memory for a few minutes; requests that go
 * through a proxy are never resolved here, so no lookup bypasses the proxy.
 *
 * Listeners are added when the background starts, before anything else: Firefox
 * holds back requests at browser start until they are, and requests that come
 * before the rules are loaded wait for them.
 */
import { browser } from 'wxt/browser';
import { COMPILED } from '../lists/compiled';
import { useWebRequestEngine, type NetApi } from './net';
import { CATALOG } from '../lists/catalog';
import type { ModifierIndex, ReplaceFilter, Sourced } from './modifiers-core';
import { rewriteBody, type BodyChange } from './response-body';
import {
  applyRuleUpdate,
  canUncloak,
  cloakedBy,
  decide,
  decideResponse,
  DYNAMIC_RULESET,
  FrameAllowances,
  modifyHeaders,
  noteMatch,
  prepareRequest,
  redirectTarget,
  regexSupport,
  RuleIndex,
  SESSION_RULESET,
  type Entry,
  type HttpHeader,
  type MatchedRule,
  type NetRequest,
  type NetRule,
  type AllowAllFrame,
  type Decision,
  uncloakedBlock,
  uncloakedRequest,
} from './webrequest-core';

export const WR_RULES_KEY = 'webRequestRules';
export const WR_STATE_KEY = 'webRequestState';
export const WR_SESSION_KEY = 'webRequestSession';
/** Firefox's webRequest has no rule quota; report a count no plan can reach. */
export const UNLIMITED_RULES = Number.MAX_SAFE_INTEGER;

interface StaticState {
  enabled: string[];
  /** rulesetId → rule ids switched off (filter updates). */
  disabled: Record<string, number[]>;
}

// ── State ───────────────────────────────────────────────────────────────────
let dynamicRules: NetRule[] = [];
let sessionRules: NetRule[] = [];
let staticState: StaticState = { enabled: [], disabled: {} };
let sessionIndex = new RuleIndex(SESSION_RULESET, []);
let dynamicIndex = new RuleIndex(DYNAMIC_RULESET, []);
/** Rules of the enabled static rulesets (rules are shared with the index, so this costs little). */
const staticRules = new Map<string, NetRule[]>();
let staticIndex = new RuleIndex([]);
let indexes: RuleIndex[] = [];
let ready: Promise<void> | null = null;
/** Whether any enabled ruleset holds response-header rules (requests are then kept for that stage). */
let hasResponseRules = false;
let isReady = false;

const frames = new FrameAllowances();
const matched = new Map<number, MatchedRule[]>();
/** Requests waiting for their header stages. */
const pending = new Map<string, { req: NetRequest; headers: Entry[]; allowPriority: number; replace: Sourced<ReplaceFilter>[] }>();
const PENDING_MAX = 5000;

let badgeOn = false;
const badgeCounts = new Map<number, number>();
const badgeDirty = new Set<number>();
let badgeTimer: ReturnType<typeof setTimeout> | null = null;

// Updates are serialised, like the browser's own API calls.
let writes: Promise<unknown> = Promise.resolve();
function serial<T>(job: () => Promise<T>): Promise<T> {
  const run = writes.then(job);
  writes = run.catch(() => {});
  return run;
}

const rulesetExists = (id: string) => COMPILED.lists.some((l) => l.rulesetId === id);

async function fetchRuleset(rulesetId: string): Promise<NetRule[]> {
  try {
    const res = await fetch(browser.runtime.getURL(`/rulesets/${rulesetId}.json` as '/'));
    return (await res.json()) as NetRule[];
  } catch (err) {
    console.error('[velum] ruleset', rulesetId, err);
    return [];
  }
}

async function loadRuleset(rulesetId: string): Promise<void> {
  if (!staticRules.has(rulesetId)) staticRules.set(rulesetId, await fetchRuleset(rulesetId));
}

/** Rebuilds the index of the enabled static rulesets (in catalogue order, so ties resolve the same way). */
function indexStatic() {
  staticIndex = new RuleIndex(
    staticState.enabled.flatMap((rulesetId) => {
      const rules = staticRules.get(rulesetId);
      return rules ? [{ rulesetId, rules, disabled: staticState.disabled[rulesetId] }] : [];
    }),
  );
}

function defaultEnabled(): string[] {
  return CATALOG.filter((l) => l.defaultEnabled).flatMap((l) => {
    const c = COMPILED.lists.find((x) => x.id === l.id);
    return c ? [c.rulesetId] : [];
  });
}

async function load(): Promise<void> {
  const [local, session] = await Promise.all([
    browser.storage.local.get([WR_RULES_KEY, WR_STATE_KEY]),
    browser.storage.session.get(WR_SESSION_KEY).catch(() => ({}) as Record<string, unknown>),
  ]);
  dynamicRules = (local[WR_RULES_KEY] as NetRule[] | undefined) ?? [];
  sessionRules = (session[WR_SESSION_KEY] as NetRule[] | undefined) ?? [];
  const stored = local[WR_STATE_KEY] as StaticState | undefined;
  staticState = stored
    ? { enabled: stored.enabled.filter(rulesetExists), disabled: stored.disabled ?? {} }
    : { enabled: defaultEnabled(), disabled: {} };
  dynamicIndex = new RuleIndex(DYNAMIC_RULESET, dynamicRules);
  sessionIndex = new RuleIndex(SESSION_RULESET, sessionRules);
  await Promise.all([...staticState.enabled.map(loadRuleset), modifiersLoaded]);
  indexStatic();
  rebuild();
  isReady = true;
}

const whenReady = () => (ready ??= load().catch((err) => {
  console.error('[velum] webRequest rules', err);
  isReady = true;
}));

const saveState = () => browser.storage.local.set({ [WR_STATE_KEY]: staticState });

/**
 * Dynamic rules are written once a burst of updates settles (an engine sync
 * makes several in a row). Losing the last burst to a crash is harmless: the
 * background rebuilds every dynamic rule family at start-up (`syncEngine`).
 */
let saveTimer: ReturnType<typeof setTimeout> | null = null;
function saveDynamic() {
  saveTimer ??= setTimeout(() => {
    saveTimer = null;
    void browser.storage.local.set({ [WR_RULES_KEY]: dynamicRules }).catch((err) => console.error('[velum] webRequest rules', err));
  }, 300);
}

const matchOf = (e: Entry) => ({ rulesetId: e.rulesetId, ruleId: e.rule.id, action: e.rule.action.type });

// ── Matches and the badge ───────────────────────────────────────────────────
function note(tabId: number, e: { rulesetId: string; ruleId: number; action: string }, timeStamp: number, cname?: string) {
  if (tabId < 0) return;
  let list = matched.get(tabId);
  if (!list) matched.set(tabId, (list = []));
  noteMatch(list, { rulesetId: e.rulesetId, ruleId: e.ruleId, action: e.action, tabId, timeStamp, ...(cname ? { cname } : {}) });
}

/** Counts a tab that a `$popup` filter closed (`popups.ts`) for the page that opened it. No rule has id 0. */
export function notePopup(openerTabId: number, rulesetId: string, timeStamp: number): void {
  note(openerTabId, { rulesetId, ruleId: 0, action: 'block' }, timeStamp);
  countForBadge(openerTabId);
}

// ── Filters that change a response or a block (`modifiers.ts`) ──────────────
type ReplaceStage = (d: ResponseDetails, req: NetRequest, filters: Sourced<ReplaceFilter>[], headers: HttpHeader[]) => Promise<BodyChange | null>;
let modifiers: ModifierIndex | null = null;
let modifiersLoaded: Promise<void> | null = null;
let replaceStage: ReplaceStage | null = null;

/** Takes the `$replace`, `$redirect-rule` and `$cname` filters in effect; requests wait for a promise at start-up only. */
export function useModifiers(index: ModifierIndex | Promise<ModifierIndex>, stage: ReplaceStage): void {
  replaceStage = stage;
  if (!(index instanceof Promise)) {
    modifiers = index;
    return;
  }
  modifiersLoaded = index.then(
    (loaded) => void (modifiers ??= loaded),
    (err) => console.error('[velum] modifier filters', err),
  );
}

/** The answer to a blocked request: nothing, or the resource a `$redirect-rule` names. */
function blocked(d: Details, req: NetRequest): BlockingResponse {
  countForBadge(d.tabId);
  const path = req.type === 'main_frame' ? null : modifiers?.redirectFor(req);
  return path ? { redirectUrl: extensionUrl(path) } : { cancel: true };
}

// ── CNAME uncloaking ────────────────────────────────────────────────────────
let uncloakOn = true;
/** host → canonical name (null: none or unknown), until a time. */
const cnames = new Map<string, { name: string | null; until: number }>();
const resolving = new Map<string, Promise<string | null>>();
const CNAME_TTL_MS = 10 * 60_000;
const CNAME_FAIL_TTL_MS = 60_000;
const CNAME_TIMEOUT_MS = 2000;
const CNAME_CACHE_MAX = 4096;

type DnsApi = { resolve(host: string, flags: string[]): Promise<{ canonicalName?: string }> };
const dnsApi = () => (browser as unknown as { dns?: DnsApi }).dns;

/** Turns CNAME uncloaking on or off (`settings.uncloakCname`). */
export function setCnameUncloaking(on: boolean): void {
  uncloakOn = on;
  if (!on) cnames.clear();
}

function knownCname(host: string): string | null | undefined {
  const c = cnames.get(host);
  if (!c) return undefined;
  if (c.until > Date.now()) return c.name;
  cnames.delete(host);
  return undefined;
}

function remember(host: string, name: string | null, ttl: number) {
  if (cnames.size >= CNAME_CACHE_MAX) cnames.delete(cnames.keys().next().value!);
  cnames.set(host, { name, until: Date.now() + ttl });
}

function resolveCname(host: string, dns: DnsApi): Promise<string | null> {
  let p = resolving.get(host);
  if (!p) {
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), CNAME_TIMEOUT_MS));
    p = Promise.race([
      dns.resolve(host, ['canonical_name']).then(
        (r) => {
          const name = r.canonicalName ?? null;
          remember(host, name, CNAME_TTL_MS);
          return name;
        },
        () => {
          remember(host, null, CNAME_FAIL_TTL_MS);
          return null;
        },
      ),
      timeout,
    ]).finally(() => resolving.delete(host));
    resolving.set(host, p);
  }
  return p;
}

const badgeApi = () =>
  (browser as unknown as { action?: typeof browser.action; browserAction?: typeof browser.action }).action ??
  (browser as unknown as { browserAction: typeof browser.action }).browserAction;

function countForBadge(tabId: number, reset = false) {
  if (tabId < 0) return;
  badgeCounts.set(tabId, reset ? 0 : (badgeCounts.get(tabId) ?? 0) + 1);
  if (!badgeOn) return;
  badgeDirty.add(tabId);
  badgeTimer ??= setTimeout(() => {
    badgeTimer = null;
    for (const id of badgeDirty) {
      const n = badgeCounts.get(id) ?? 0;
      void badgeApi()?.setBadgeText({ tabId: id, text: n ? String(n) : '' })?.catch?.(() => {});
    }
    badgeDirty.clear();
  }, 250);
}

// ── Listeners ───────────────────────────────────────────────────────────────
interface Details {
  requestId: string;
  url: string;
  type: string;
  method: string;
  tabId: number;
  frameId: number;
  parentFrameId: number;
  timeStamp: number;
  documentUrl?: string;
  originUrl?: string;
  frameAncestors?: { url: string; frameId: number }[];
  requestHeaders?: HttpHeader[];
  responseHeaders?: HttpHeader[];
  /** Set when the request goes through a proxy. */
  proxyInfo?: { type?: string } | null;
}

const extensionUrl = (path: string) => browser.runtime.getURL(path as '/');

/** Requests the extension makes itself (its background and pages); the API leaves them alone. */
function isOwnRequest(d: Details): boolean {
  if (d.type === 'main_frame') return false;
  const from = d.documentUrl ?? d.originUrl ?? '';
  return from.startsWith('moz-extension:') || from.startsWith('chrome-extension:');
}

function onRequest(d: Details): BlockingResponse | Promise<BlockingResponse> {
  if (isOwnRequest(d)) return {};
  const req = prepareRequest(d);
  if (!req) return {};
  const ancestors = (d.frameAncestors ?? []).map((f) => f.frameId);
  const inherited =
    req.type === 'main_frame'
      ? null
      : req.type === 'sub_frame'
        ? frames.get(d.tabId, d.parentFrameId, ancestors)
        : frames.get(d.tabId, d.frameId, ancestors);
  const decision = decide(indexes, req, inherited);
  if (req.type === 'main_frame') countForBadge(d.tabId, true);

  const winner = decision.winner;
  const isDoc = req.type === 'main_frame' || req.type === 'sub_frame';
  if (winner) note(d.tabId, matchOf(winner), d.timeStamp);
  else if (decision.inherited && isDoc) note(d.tabId, { ...decision.inherited, action: 'allowAllRequests' }, d.timeStamp);

  const type = winner?.rule.action.type;
  if (type === 'block') return blocked(d, req);
  if (winner && (type === 'redirect' || type === 'upgradeScheme')) {
    const target = redirectTarget(winner, req, extensionUrl);
    if (target) {
      countForBadge(d.tabId);
      return { redirectUrl: target };
    }
  }

  const dns = uncloakOn ? dnsApi() : undefined;
  // Behind a proxy the host is the proxy's to resolve: a lookup here would leave it.
  const proxied = !!d.proxyInfo && d.proxyInfo.type !== 'direct';
  if (dns && !proxied && canUncloak(req, decision)) {
    const known = knownCname(req.host);
    if (known === undefined) {
      return resolveCname(req.host, dns).then((name) => uncloak(d, req, inherited, name) ?? goAhead(d, req, decision));
    }
    const blocked = uncloak(d, req, inherited, known);
    if (blocked) return blocked;
  }
  return goAhead(d, req, decision);
}

type BlockingResponse = { cancel?: boolean; redirectUrl?: string };

/** Blocks the request when a block rule matches it under its canonical name. */
function uncloak(d: Details, req: NetRequest, inherited: AllowAllFrame | null, name: string | null): BlockingResponse | null {
  const cname = cloakedBy(req.host, name);
  if (!cname) return null;
  const block = uncloakedBlock(indexes, uncloakedRequest(req, cname), inherited);
  if (!block || modifiers?.exceptsUncloaking(req)) return null;
  note(d.tabId, matchOf(block), d.timeStamp, cname);
  return blocked(d, req);
}

/** A request that goes ahead: its document's allowAllRequests, and the header stages it waits for. */
function goAhead(d: Details, req: NetRequest, decision: Decision): BlockingResponse {
  for (const h of decision.headers) note(d.tabId, matchOf(h), d.timeStamp);
  if ((req.type === 'main_frame' || req.type === 'sub_frame') && d.tabId >= 0) frames.set(d.tabId, d.frameId, decision.frameAllowAll);
  // Nothing changes on paused sites and those a filter excepts as a whole.
  const replace = decision.inherited || decision.frameAllowAll ? [] : (modifiers?.replaceFor(req) ?? []);
  // Keep the request for the header stages only when a rule waits there.
  if (replace.length || decision.headers.length || (hasResponseRules && indexes.some((i) => i.responseMatches(req).length))) {
    if (pending.size >= PENDING_MAX) pending.delete(pending.keys().next().value!);
    pending.set(d.requestId, { req, headers: decision.headers, allowPriority: decision.allowPriority, replace });
  }
  return {};
}

function rebuild() {
  indexes = [sessionIndex, dynamicIndex, staticIndex];
  hasResponseRules = indexes.some((i) => i.hasResponseStage);
}

function onSendHeaders(d: Details): { requestHeaders?: HttpHeader[] } {
  const p = pending.get(d.requestId);
  if (!p?.headers.length || !d.requestHeaders) return {};
  const headers = modifyHeaders(d.requestHeaders, p.headers, 'requestHeaders');
  return headers ? { requestHeaders: headers } : {};
}

function onHeaders(d: Details): { cancel?: boolean; responseHeaders?: HttpHeader[] } {
  const p = pending.get(d.requestId);
  if (!p) return {};
  if (hasResponseRules) {
    const block = decideResponse(indexes, p.req, p.allowPriority, d.responseHeaders ?? []);
    if (block) {
      note(d.tabId, matchOf(block), d.timeStamp);
      countForBadge(d.tabId);
      pending.delete(d.requestId);
      return { cancel: true };
    }
  }
  if (!p.headers.length || !d.responseHeaders) return {};
  const headers = modifyHeaders(d.responseHeaders, p.headers, 'responseHeaders');
  return headers ? { responseHeaders: headers } : {};
}

export type ResponseDetails = Details & { statusCode?: number };
/** What the HTML filters change in a document. */
export interface DocumentEdit {
  headers: HttpHeader[] | null;
  change?: BodyChange;
}
type DocumentStage = (d: ResponseDetails, headers: HttpHeader[]) => Promise<DocumentEdit | null>;
let documentStage: DocumentStage | null = null;

/** Hands document responses that go ahead to the HTML filters (`html-filter.ts`); they may change headers and body. */
export const useDocumentStage = (stage: DocumentStage): void => void (documentStage = stage);

function onHeadersReceived(d: ResponseDetails): ReturnType<typeof onHeaders> | Promise<ReturnType<typeof onHeaders>> {
  const waiting = pending.get(d.requestId);
  const result = onHeaders(d);
  const isDocument = d.type === 'main_frame' || d.type === 'sub_frame';
  if (result.cancel || !d.responseHeaders || !((isDocument && documentStage) || waiting?.replace.length)) return result;
  return editResponse(d, result.responseHeaders ?? d.responseHeaders, isDocument, waiting).then(
    (headers) => (headers ? { responseHeaders: headers } : result),
    (err) => {
      console.error('[velum] response filters', err);
      return result;
    },
  );
}

/** Applies `$replace` and HTML filters to one response, in that order. Returns the headers when they change. */
async function editResponse(
  d: ResponseDetails,
  headers: HttpHeader[],
  isDocument: boolean,
  waiting: { req: NetRequest; replace: Sourced<ReplaceFilter>[] } | undefined,
): Promise<HttpHeader[] | null> {
  // First: a new page clears the record of what was changed in the last one.
  const html = isDocument && documentStage ? await documentStage(d, headers) : null;
  const text = waiting?.replace.length && replaceStage ? await replaceStage(d, waiting.req, waiting.replace, headers) : null;
  const changes = [text, html?.change].filter((c): c is BodyChange => !!c);
  if (changes.length) rewriteBody(d.requestId, changes);
  return html?.headers ?? null;
}

/**
 * Adds the blocking listeners. Call first thing in the background, so
 * Firefox holds back requests made at browser start until they are in place.
 */
export function startWebRequestEngine(): void {
  const wr = browser.webRequest as unknown as {
    onBeforeRequest: { addListener: (fn: (d: Details) => unknown, filter: object, spec: string[]) => void };
    onBeforeSendHeaders: { addListener: (fn: (d: Details) => unknown, filter: object, spec: string[]) => void };
    onHeadersReceived: { addListener: (fn: (d: Details) => unknown, filter: object, spec: string[]) => void };
    onCompleted: { addListener: (fn: (d: Details) => void, filter: object) => void };
    onErrorOccurred: { addListener: (fn: (d: Details) => void, filter: object) => void };
    onBeforeRedirect: { addListener: (fn: (d: Details) => void, filter: object) => void };
  };
  useWebRequestEngine(webRequestNet as unknown as NetApi);
  const filter = { urls: ['<all_urls>'] };
  void whenReady();
  wr.onBeforeRequest.addListener((d) => (isReady ? onRequest(d) : whenReady().then(() => onRequest(d))), filter, ['blocking']);
  wr.onBeforeSendHeaders.addListener(onSendHeaders, filter, ['blocking', 'requestHeaders']);
  wr.onHeadersReceived.addListener(onHeadersReceived, filter, ['blocking', 'responseHeaders']);
  const done = (d: Details) => void pending.delete(d.requestId);
  wr.onCompleted.addListener(done, filter);
  wr.onErrorOccurred.addListener(done, filter);
  // A server redirect runs onBeforeRequest again for the new address.
  wr.onBeforeRedirect.addListener(done, filter);

  browser.tabs.onRemoved.addListener((tabId) => {
    frames.dropTab(tabId);
    // The background still counts the closed page's blocks (tab ids are not reused).
    setTimeout(() => matched.delete(tabId), 10_000);
    badgeCounts.delete(tabId);
  });
}

// ── The declarativeNetRequest subset (see `net.ts`) ─────────────────────────
type RuleUpdate = { removeRuleIds?: number[]; addRules?: NetRule[] };

export const webRequestNet = {
  async getDynamicRules(filter?: { ruleIds?: number[] }): Promise<NetRule[]> {
    await whenReady();
    const ids = filter?.ruleIds ? new Set(filter.ruleIds) : null;
    return structuredClone(ids ? dynamicRules.filter((r) => ids.has(r.id)) : dynamicRules);
  },

  updateDynamicRules(update: RuleUpdate): Promise<void> {
    return serial(async () => {
      await whenReady();
      const next = applyRuleUpdate(dynamicRules, structuredClone(update));
      dynamicRules = next;
      dynamicIndex = new RuleIndex(DYNAMIC_RULESET, next);
      rebuild();
      saveDynamic();
    });
  },

  async getSessionRules(filter?: { ruleIds?: number[] }): Promise<NetRule[]> {
    await whenReady();
    const ids = filter?.ruleIds ? new Set(filter.ruleIds) : null;
    return structuredClone(ids ? sessionRules.filter((r) => ids.has(r.id)) : sessionRules);
  },

  updateSessionRules(update: RuleUpdate): Promise<void> {
    return serial(async () => {
      await whenReady();
      const next = applyRuleUpdate(sessionRules, structuredClone(update));
      sessionRules = next;
      sessionIndex = new RuleIndex(SESSION_RULESET, next);
      rebuild();
      await browser.storage.session.set({ [WR_SESSION_KEY]: next });
    });
  },

  async getEnabledRulesets(): Promise<string[]> {
    await whenReady();
    return [...staticState.enabled];
  },

  updateEnabledRulesets(update: { enableRulesetIds?: string[]; disableRulesetIds?: string[] }): Promise<void> {
    return serial(async () => {
      await whenReady();
      const unknown = [...(update.enableRulesetIds ?? []), ...(update.disableRulesetIds ?? [])].find((id) => !rulesetExists(id));
      if (unknown) throw new Error(`Invalid ruleset id: ${unknown}`);
      const off = new Set(update.disableRulesetIds ?? []);
      const on = (update.enableRulesetIds ?? []).filter((id) => !off.has(id) && !staticState.enabled.includes(id));
      await Promise.all(on.map(loadRuleset));
      for (const id of off) staticRules.delete(id);
      const enabled = new Set([...staticState.enabled.filter((id) => !off.has(id)), ...on]);
      staticState = { ...staticState, enabled: COMPILED.lists.map((l) => l.rulesetId).filter((id) => enabled.has(id)) };
      if (on.length || off.size) indexStatic();
      rebuild();
      await saveState();
    });
  },

  async getAvailableStaticRuleCount(): Promise<number> {
    return UNLIMITED_RULES;
  },

  async getDisabledRuleIds(options: { rulesetId: string }): Promise<number[]> {
    await whenReady();
    return [...(staticState.disabled[options.rulesetId] ?? [])];
  },

  updateStaticRules(options: { rulesetId: string; enableRuleIds?: number[]; disableRuleIds?: number[] }): Promise<void> {
    return serial(async () => {
      await whenReady();
      if (!rulesetExists(options.rulesetId)) throw new Error(`Invalid ruleset id: ${options.rulesetId}`);
      const ids = new Set(staticState.disabled[options.rulesetId] ?? []);
      for (const id of options.enableRuleIds ?? []) ids.delete(id);
      for (const id of options.disableRuleIds ?? []) ids.add(id);
      const disabled = { ...staticState.disabled };
      if (ids.size) disabled[options.rulesetId] = [...ids].sort((a, b) => a - b);
      else delete disabled[options.rulesetId];
      staticState = { ...staticState, disabled };
      if (staticRules.has(options.rulesetId)) indexStatic();
      rebuild();
      await saveState();
    });
  },

  async getMatchedRules(filter?: { tabId?: number; minTimeStamp?: number }) {
    const since = filter?.minTimeStamp ?? 0;
    const lists = filter?.tabId !== undefined ? [matched.get(filter.tabId) ?? []] : [...matched.values()];
    return {
      rulesMatchedInfo: lists.flatMap((list) =>
        list
          .filter((m) => m.timeStamp >= since)
          .map((m) => ({
            rule: { rulesetId: m.rulesetId, ruleId: m.ruleId },
            tabId: m.tabId,
            timeStamp: m.timeStamp,
            // Velum's own fields: what the rule did, and the canonical name a CNAME-cloaked request was blocked under.
            action: m.action,
            ...(m.cname ? { cname: m.cname } : {}),
          })),
      ),
    };
  },

  async isRegexSupported(options: { regex: string; isCaseSensitive?: boolean }) {
    return regexSupport(options.regex, options.isCaseSensitive);
  },

  async setExtensionActionOptions(options: { displayActionCountAsBadgeText?: boolean }): Promise<void> {
    if (options.displayActionCountAsBadgeText === undefined || options.displayActionCountAsBadgeText === badgeOn) return;
    badgeOn = options.displayActionCountAsBadgeText;
    const tabs = await browser.tabs.query({});
    await Promise.all(
      tabs.map((t) => {
        if (t.id === undefined) return null;
        const n = badgeCounts.get(t.id) ?? 0;
        return badgeApi()?.setBadgeText({ tabId: t.id, text: badgeOn && n ? String(n) : '' })?.catch?.(() => {});
      }),
    );
  },
};
