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
 * Listeners are added when the background starts, before anything else: Firefox
 * holds back requests at browser start until they are, and requests that come
 * before the rules are loaded wait for them.
 */
import { browser } from 'wxt/browser';
import { COMPILED } from '../lists/compiled';
import { useWebRequestEngine, type NetApi } from './net';
import { CATALOG } from '../lists/catalog';
import {
  applyRuleUpdate,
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
const pending = new Map<string, { req: NetRequest; headers: Entry[]; allowPriority: number }>();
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
  await Promise.all(staticState.enabled.map(loadRuleset));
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

// ── Matches and the badge ───────────────────────────────────────────────────
function note(tabId: number, e: { rulesetId: string; ruleId: number }, timeStamp: number) {
  if (tabId < 0) return;
  let list = matched.get(tabId);
  if (!list) matched.set(tabId, (list = []));
  noteMatch(list, { rulesetId: e.rulesetId, ruleId: e.ruleId, tabId, timeStamp });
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
}

const extensionUrl = (path: string) => browser.runtime.getURL(path as '/');

/** Requests the extension makes itself (its background and pages); the API leaves them alone. */
function isOwnRequest(d: Details): boolean {
  if (d.type === 'main_frame') return false;
  const from = d.documentUrl ?? d.originUrl ?? '';
  return from.startsWith('moz-extension:') || from.startsWith('chrome-extension:');
}

function onRequest(d: Details): { cancel?: boolean; redirectUrl?: string } {
  if (isOwnRequest(d)) return {};
  const req = prepareRequest(d);
  if (!req) return {};
  const isDoc = req.type === 'main_frame' || req.type === 'sub_frame';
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
  if (winner) note(d.tabId, { rulesetId: winner.rulesetId, ruleId: winner.rule.id }, d.timeStamp);
  else if (decision.inherited && isDoc) note(d.tabId, decision.inherited, d.timeStamp);
  for (const h of decision.headers) note(d.tabId, { rulesetId: h.rulesetId, ruleId: h.rule.id }, d.timeStamp);

  const type = winner?.rule.action.type;
  if (type === 'block') {
    countForBadge(d.tabId);
    return { cancel: true };
  }
  if (winner && (type === 'redirect' || type === 'upgradeScheme')) {
    const target = redirectTarget(winner, req, extensionUrl);
    if (target) {
      countForBadge(d.tabId);
      return { redirectUrl: target };
    }
  }
  if (isDoc && d.tabId >= 0) frames.set(d.tabId, d.frameId, decision.frameAllowAll);
  // Keep the request for the header stages only when a rule waits there.
  if (decision.headers.length || (hasResponseRules && indexes.some((i) => i.responseMatches(req).length))) {
    if (pending.size >= PENDING_MAX) pending.delete(pending.keys().next().value!);
    pending.set(d.requestId, { req, headers: decision.headers, allowPriority: decision.allowPriority });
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
      note(d.tabId, { rulesetId: block.rulesetId, ruleId: block.rule.id }, d.timeStamp);
      countForBadge(d.tabId);
      pending.delete(d.requestId);
      return { cancel: true };
    }
  }
  if (!p.headers.length || !d.responseHeaders) return {};
  const headers = modifyHeaders(d.responseHeaders, p.headers, 'responseHeaders');
  return headers ? { responseHeaders: headers } : {};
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
  wr.onHeadersReceived.addListener(onHeaders, filter, ['blocking', 'responseHeaders']);
  const done = (d: Details) => void pending.delete(d.requestId);
  wr.onCompleted.addListener(done, filter);
  wr.onErrorOccurred.addListener(done, filter);
  // A server redirect runs onBeforeRequest again for the new address.
  wr.onBeforeRedirect.addListener(done, filter);

  browser.tabs.onRemoved.addListener((tabId) => {
    frames.dropTab(tabId);
    matched.delete(tabId);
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
          .map((m) => ({ rule: { rulesetId: m.rulesetId, ruleId: m.ruleId }, tabId: m.tabId, timeStamp: m.timeStamp })),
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
