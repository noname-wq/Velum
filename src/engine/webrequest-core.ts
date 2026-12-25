/**
 * Firefox network backend, pure part: evaluates DNR-format rules the way
 * Chromium's `declarativeNetRequest` does, for the blocking `webRequest`
 * listeners in `webrequest.ts`.
 *
 * Velum builds every network rule in DNR form (static rulesets compiled at
 * build time, dynamic rules for updates, the user's filters, pauses,
 * exceptions, levels, privacy and warnings, session rules for tests). On
 * Firefox the same rules are evaluated here, so their ids and priorities keep
 * their meaning on both browsers:
 *
 * - The matching rule with the highest priority wins. At equal priority:
 *   allow > allowAllRequests > block > upgradeScheme > redirect.
 * - An `allowAllRequests` rule matched by a page or frame request counts, at
 *   its priority, for every request of that document and of its child frames.
 * - `modifyHeaders` rules above the highest matching allow rule apply, in
 *   descending priority, when the request is neither blocked nor redirected.
 * - Rules with a response-header condition are evaluated when the response
 *   headers arrive (`decideResponse`).
 *
 * Rules are indexed by request domain, by a token of their URL filter, or by
 * initiator domain; the rest are checked for every request.
 */
import { siteOf, toResourceType, urlFilterToRegExp, type ResourceType } from './dnr-match';

export interface HeaderCondition {
  header: string;
  values?: string[];
  excludedValues?: string[];
}

export interface NetCondition {
  urlFilter?: string;
  regexFilter?: string;
  isUrlFilterCaseSensitive?: boolean;
  requestDomains?: string[];
  excludedRequestDomains?: string[];
  initiatorDomains?: string[];
  excludedInitiatorDomains?: string[];
  domainType?: 'firstParty' | 'thirdParty';
  resourceTypes?: string[];
  excludedResourceTypes?: string[];
  requestMethods?: string[];
  excludedRequestMethods?: string[];
  tabIds?: number[];
  excludedTabIds?: number[];
  responseHeaders?: HeaderCondition[];
  excludedResponseHeaders?: HeaderCondition[];
}

export interface HeaderInfo {
  header: string;
  operation: 'append' | 'set' | 'remove';
  value?: string;
}

export interface UrlTransform {
  scheme?: string;
  host?: string;
  port?: string;
  path?: string;
  query?: string;
  fragment?: string;
  username?: string;
  password?: string;
  queryTransform?: {
    removeParams?: string[];
    addOrReplaceParams?: { key: string; value: string; replaceOnly?: boolean }[];
  };
}

export interface NetAction {
  type: string;
  redirect?: { url?: string; extensionPath?: string; regexSubstitution?: string; transform?: UrlTransform };
  requestHeaders?: HeaderInfo[];
  responseHeaders?: HeaderInfo[];
}

export interface NetRule {
  id: number;
  priority?: number;
  action: NetAction;
  condition: NetCondition;
}

/** Ruleset ids for rules that are not in a static ruleset (as `getMatchedRules` names them). */
export const DYNAMIC_RULESET = '_dynamic';
export const SESSION_RULESET = '_session';

/** A request as the matcher sees it. */
export interface NetRequest {
  /** Address without its fragment. */
  url: string;
  lowerUrl: string;
  scheme: string;
  host: string;
  /** `host` and its parent domains, longest first. */
  hostSuffixes: string[];
  type: ResourceType;
  method: string;
  tabId: number;
  /** Host of the document that made the request (none for a typed navigation). */
  initiatorHost?: string;
  initiatorSuffixes: string[];
  thirdParty: boolean;
  /** Alphanumeric runs of the lower-cased address. */
  tokens: Set<string>;
}

export interface RequestDetails {
  url: string;
  type: string;
  method?: string;
  tabId?: number;
  /** Chromium */
  initiator?: string;
  /** Firefox: the document that made the request, and the page that started a navigation. */
  documentUrl?: string;
  originUrl?: string;
}

const TOKEN_RE = /[a-z0-9]+/g;

function suffixes(host: string): string[] {
  const out = [host];
  for (let i = host.indexOf('.'); i !== -1; i = host.indexOf('.', i + 1)) out.push(host.slice(i + 1));
  return out;
}

/**
 * A URL's host as DNR domain conditions see it: without a trailing dot, IPv6
 * in brackets (Chromium matches `[::1]`, never `::1`).
 */
function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const h = new URL(url).hostname.replace(/\.$/, '');
    return h || undefined;
  } catch {
    return undefined;
  }
}

/** Prepares `webRequest` details for matching, or null for addresses rules never see. */
export function prepareRequest(d: RequestDetails): NetRequest | null {
  let parsed: URL;
  try {
    parsed = new URL(d.url);
  } catch {
    return null;
  }
  const scheme = parsed.protocol.slice(0, -1);
  if (scheme !== 'http' && scheme !== 'https' && scheme !== 'ws' && scheme !== 'wss') return null;
  const host = parsed.hostname.replace(/\.$/, '');
  const hash = d.url.indexOf('#');
  const url = hash === -1 ? d.url : d.url.slice(0, hash);
  const lowerUrl = url.toLowerCase();
  const type = toResourceType(d.type);
  // A page's initiator is whoever navigated to it; a subresource's is its document.
  const initiatorHost =
    type === 'main_frame' ? hostOf(d.initiator ?? d.originUrl) : hostOf(d.initiator ?? d.documentUrl ?? d.originUrl);
  return {
    url,
    lowerUrl,
    scheme,
    host,
    hostSuffixes: suffixes(host),
    type,
    method: (d.method ?? 'GET').toLowerCase(),
    tabId: d.tabId ?? -1,
    initiatorHost,
    initiatorSuffixes: initiatorHost ? suffixes(initiatorHost) : [],
    // Requests without an initiator (typed navigations) are first-party.
    thirdParty: initiatorHost !== undefined && siteOf(initiatorHost) !== siteOf(host),
    tokens: new Set(lowerUrl.match(TOKEN_RE) ?? []),
  };
}

// ── Compiled rules ──────────────────────────────────────────────────────────

const ACTION_RANK: Record<string, number> = { allow: 0, allowAllRequests: 1, block: 2, upgradeScheme: 3, redirect: 4 };

export interface Entry {
  rulesetId: string;
  rule: NetRule;
  priority: number;
  /** Tie-break rank of the action (lower wins); modifyHeaders have none. */
  rank: number;
  types: Set<string> | null;
  excludedTypes: Set<string> | null;
  requestDomains: Set<string> | null;
  excludedRequestDomains: Set<string> | null;
  initiatorDomains: Set<string> | null;
  excludedInitiatorDomains: Set<string> | null;
  methods: Set<string> | null;
  excludedMethods: Set<string> | null;
  /** Compiled on first use; null when the pattern does not compile. */
  re?: RegExp | null;
  /** Lookup in which the entry was last checked (skips duplicates across buckets). */
  mark: number;
  /** For a bare `||host^` filter: the host, checked instead of the pattern. */
  anchorHost?: string;
}

const setOf = <T>(list: T[] | undefined): Set<T> | null => (list ? new Set(list) : null);

function compileEntry(rulesetId: string, rule: NetRule): Entry {
  const c = rule.condition;
  return {
    rulesetId,
    rule,
    priority: rule.priority ?? 1,
    rank: ACTION_RANK[rule.action.type] ?? 9,
    types: setOf(c.resourceTypes),
    excludedTypes: setOf(c.excludedResourceTypes),
    requestDomains: setOf(c.requestDomains),
    excludedRequestDomains: setOf(c.excludedRequestDomains),
    initiatorDomains: setOf(c.initiatorDomains),
    excludedInitiatorDomains: setOf(c.excludedInitiatorDomains),
    methods: setOf(c.requestMethods),
    excludedMethods: setOf(c.excludedRequestMethods),
    mark: 0,
  };
}

let lookup = 0;

function anyIn(list: string[], set: Set<string>): boolean {
  for (let i = 0; i < list.length; i++) if (set.has(list[i]!)) return true;
  return false;
}

function patternOf(e: Entry): RegExp | null | undefined {
  if (e.re !== undefined) return e.re;
  const c = e.rule.condition;
  const cs = c.isUrlFilterCaseSensitive === true;
  try {
    if (c.regexFilter !== undefined) e.re = new RegExp(c.regexFilter, cs ? '' : 'i');
    else if (c.urlFilter !== undefined) e.re = urlFilterToRegExp(c.urlFilter, cs);
    else e.re = undefined;
  } catch {
    e.re = null;
  }
  return e.re;
}

/** Whether an entry's condition (response headers aside) matches the request. */
export function entryMatches(e: Entry, req: NetRequest): boolean {
  if (e.types) {
    if (!e.types.has(req.type)) return false;
  } else if (e.excludedTypes) {
    if (e.excludedTypes.has(req.type)) return false;
  } else if (req.type === 'main_frame') {
    // With neither list, every type but main_frame matches.
    return false;
  }
  if (e.methods && !e.methods.has(req.method)) return false;
  if (e.excludedMethods?.has(req.method)) return false;
  const c = e.rule.condition;
  if (c.tabIds && !c.tabIds.includes(req.tabId)) return false;
  if (c.excludedTabIds?.includes(req.tabId)) return false;
  if (e.requestDomains && !anyIn(req.hostSuffixes, e.requestDomains)) return false;
  if (e.excludedRequestDomains && anyIn(req.hostSuffixes, e.excludedRequestDomains)) return false;
  if (e.initiatorDomains && !anyIn(req.initiatorSuffixes, e.initiatorDomains)) return false;
  if (e.excludedInitiatorDomains && anyIn(req.initiatorSuffixes, e.excludedInitiatorDomains)) return false;
  if (c.domainType && req.thirdParty !== (c.domainType === 'thirdParty')) return false;
  if (e.anchorHost !== undefined) return req.hostSuffixes.includes(e.anchorHost);
  const re = patternOf(e);
  if (re === null) return false;
  if (re && !re.test(req.url)) return false;
  return true;
}

/** Whether a header condition list matches the response headers. */
export function headersMatch(conds: HeaderCondition[], headers: { name: string; value?: string }[]): boolean {
  return conds.some((h) => {
    const name = h.header.toLowerCase();
    const values = headers.filter((x) => x.name.toLowerCase() === name).map((x) => (x.value ?? '').toLowerCase());
    if (!values.length) return false;
    const like = (pattern: string, v: string) =>
      new RegExp(`^${pattern.toLowerCase().replace(/[.+^${}()|[\]\\/]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`).test(v);
    if (h.excludedValues?.some((p) => values.some((v) => like(p, v)))) return false;
    return !h.values || h.values.some((p) => values.some((v) => like(p, v)));
  });
}

const hasHeaderCondition = (r: NetRule) => !!(r.condition.responseHeaders || r.condition.excludedResponseHeaders);

/**
 * Alphanumeric runs of a URL filter that are bounded on both sides by a
 * separator, an anchor or a literal non-alphanumeric character, so each
 * appears as a whole run in every matching address.
 */
export function urlFilterTokens(filter: string): string[] {
  const lower = filter.toLowerCase();
  const out: string[] = [];
  for (const m of lower.matchAll(TOKEN_RE)) {
    const start = m.index;
    const end = start + m[0].length;
    const before = start === 0 ? null : lower[start - 1]!;
    const after = end === lower.length ? null : lower[end]!;
    // At the start, only an anchored filter (`|`, `||`) bounds the run.
    if (before === null || before === '*') continue;
    if (before === '|' && start > 2) continue;
    if (after === null || after === '*') continue;
    if (after === '|' && end !== lower.length - 1) continue;
    if (m[0].length < 2) continue;
    out.push(m[0]);
  }
  return out;
}

/**
 * The host of a `||host^` style filter, when every address it matches has
 * that host or a subdomain of it (the host part ends at a separator).
 */
export function urlFilterHost(filter: string): string | null {
  const m = /^\|\|([a-z0-9.-]+)(?:[\^/:]|\|$|$)/i.exec(filter);
  if (!m) return null;
  const host = m[1]!.toLowerCase();
  if (host.startsWith('.') || host.endsWith('.') || !host.includes('.')) return null;
  // Without a separator after it, `||ads.com` also matches `ads.community`.
  return filter.length === m[0].length && !/[\^/:|]$/.test(m[0]) ? null : host;
}

/** Runs found in most addresses: poor index keys. */
const COMMON_TOKENS = new Set([
  'http', 'https', 'ws', 'wss', 'www', 'com', 'net', 'org', 'io', 'js', 'css', 'html', 'htm', 'php', 'json',
  'jpg', 'png', 'gif', 'svg', 'cdn', 'static', 'api', 'min', 'v1', 'v2', 'en',
]);

/** The longest bounded run of a URL filter (see `urlFilterTokens`). */
export function urlFilterToken(filter: string): string | null {
  return urlFilterTokens(filter).reduce<string | null>((best, t) => (!best || t.length > best.length ? t : best), null);
}

function scan(list: Entry[] | undefined, req: NetRequest, mark: number, out: Entry[]) {
  if (!list) return;
  for (let i = 0; i < list.length; i++) {
    const e = list[i]!;
    // Rules filed under several domains are checked once per lookup.
    if (e.mark === mark) continue;
    e.mark = mark;
    if (entryMatches(e, req)) out.push(e);
  }
}

const ALL_TYPES: ResourceType[] = [
  'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest',
  'ping', 'csp_report', 'media', 'websocket', 'webtransport', 'webbundle', 'other',
];

/** Resource types a rule can match (with neither list: all but main_frame). */
function typesOf(e: Entry): string[] {
  if (e.types) return [...e.types];
  if (e.excludedTypes) return ALL_TYPES.filter((t) => !e.excludedTypes!.has(t));
  return ALL_TYPES.filter((t) => t !== 'main_frame');
}

function push<K>(map: Map<K, Entry[]>, key: K, e: Entry) {
  const list = map.get(key);
  if (list) list.push(e);
  else map.set(key, [e]);
}

/** One ruleset (static, dynamic or session), indexed for lookups. */
/** Rules of one ruleset, for `RuleIndex.combine`. */
export interface RuleSource {
  rulesetId: string;
  rules: NetRule[];
  /** Rule ids switched off (filter updates). */
  disabled?: Iterable<number>;
}

/**
 * Rules of one or more rulesets (static, dynamic or session), indexed for
 * lookups. Each rule is filed once: under its request domains, the host of a
 * `||host^` filter, the rarest token of its URL filter, its initiator
 * domains, or else with the rules checked for every request.
 */
export class RuleIndex {
  readonly size: number;
  private byDomain = new Map<string, Entry[]>();
  private byToken = new Map<string, Entry[]>();
  private byInitiator = new Map<string, Entry[]>();
  /** Rules with no better key, filed under each resource type they apply to. */
  private generic = new Map<string, Entry[]>();
  private response: RuleIndex | null = null;

  constructor(rulesetId: string, rules: NetRule[], disabled?: Iterable<number>);
  constructor(sources: RuleSource[], responseStage?: boolean);
  constructor(a: string | RuleSource[], b?: NetRule[] | boolean, disabled?: Iterable<number>) {
    const sources = typeof a === 'string' ? [{ rulesetId: a, rules: b as NetRule[], disabled }] : a;
    const responseStage = typeof a !== 'string' && b === true;
    const late: RuleSource[] = [];
    const tokenized: { e: Entry; tokens: string[] }[] = [];
    const frequency = new Map<string, number>();
    let n = 0;
    for (const { rulesetId, rules, disabled: off } of sources) {
      const skip = new Set(off ?? []);
      const later: NetRule[] = [];
      for (const rule of rules) {
        if (skip.has(rule.id)) continue;
        if (!responseStage && hasHeaderCondition(rule)) {
          later.push(rule);
          continue;
        }
        n++;
        const e = compileEntry(rulesetId, rule);
        const c = rule.condition;
        const url = c.regexFilter === undefined ? c.urlFilter : undefined;
        const host = url !== undefined ? urlFilterHost(url) : null;
        const tokens = url !== undefined && !host ? urlFilterTokens(url) : [];
        // `||host^` is all the filter says: the domain lookup settles it.
        if (host && (url === `||${host}^` || url === `||${host}^|`)) e.anchorHost = host;
        if (c.requestDomains?.length) for (const d of new Set(c.requestDomains)) push(this.byDomain, d, e);
        else if (host) push(this.byDomain, host, e);
        else if (tokens.length) {
          tokenized.push({ e, tokens });
          for (const t of new Set(tokens)) frequency.set(t, (frequency.get(t) ?? 0) + 1);
        } else if (c.initiatorDomains?.length) for (const d of new Set(c.initiatorDomains)) push(this.byInitiator, d, e);
        else for (const t of typesOf(e)) push(this.generic, t, e);
      }
      if (later.length) late.push({ rulesetId, rules: later });
    }
    // File each rule under its rarest token, so lookups check few rules.
    const cost = (t: string) => (frequency.get(t) ?? 0) + (COMMON_TOKENS.has(t) ? 1e6 : 0) - t.length / 100;
    for (const { e, tokens } of tokenized) {
      const best = tokens.reduce((x, y) => (cost(y) < cost(x) ? y : x));
      push(this.byToken, best, e);
    }
    if (late.length) this.response = new RuleIndex(late, true);
    this.size = n + (this.response?.size ?? 0);
  }

  /** Entries whose condition matches the request (request stage). */
  matches(req: NetRequest, out: Entry[] = []): Entry[] {
    const mark = ++lookup;
    for (const s of req.hostSuffixes) scan(this.byDomain.get(s), req, mark, out);
    if (this.byToken.size) for (const t of req.tokens) scan(this.byToken.get(t), req, mark, out);
    for (const s of req.initiatorSuffixes) scan(this.byInitiator.get(s), req, mark, out);
    scan(this.generic.get(req.type), req, mark, out);
    return out;
  }

  /** Whether the ruleset holds rules with a response-header condition. */
  get hasResponseStage(): boolean {
    return this.response !== null;
  }

  /** Rules with a response-header condition, matched on everything else. */
  responseMatches(req: NetRequest, out: Entry[] = []): Entry[] {
    return this.response ? this.response.matches(req, out) : out;
  }
}

// ── Decisions ───────────────────────────────────────────────────────────────

export interface AllowAllFrame {
  rulesetId: string;
  ruleId: number;
  priority: number;
}

export interface Decision {
  /** The rule whose action is taken (block, allow, allowAllRequests, upgradeScheme, redirect). */
  winner: Entry | null;
  /** Inherited `allowAllRequests` of the document, when it wins. */
  inherited: AllowAllFrame | null;
  /** Highest priority of a matching allow or allowAllRequests rule (headers rules must beat it). */
  allowPriority: number;
  /** modifyHeaders rules to apply, highest priority first (empty when blocked or redirected). */
  headers: Entry[];
  /**
   * For a page or frame request that goes ahead: the `allowAllRequests`
   * the new document carries (its own match or its parent's).
   */
  frameAllowAll: AllowAllFrame | null;
}

const better = (a: Entry, b: Entry) => a.priority > b.priority || (a.priority === b.priority && a.rank < b.rank);

/**
 * Decides a request. `indexes` are searched in order (session, dynamic, then
 * static rulesets); `inherited` is the `allowAllRequests` of the document
 * making the request, or for a frame request, of its parent.
 */
export function decide(indexes: RuleIndex[], req: NetRequest, inherited: AllowAllFrame | null): Decision {
  const matches: Entry[] = [];
  for (const index of indexes) index.matches(req, matches);
  let winner: Entry | null = null;
  let allowPriority = inherited?.priority ?? 0;
  const headerRules: Entry[] = [];
  for (const e of matches) {
    const t = e.rule.action.type;
    if (t === 'modifyHeaders') {
      headerRules.push(e);
      continue;
    }
    if (!(t in ACTION_RANK)) continue;
    if (t === 'allowAllRequests' && req.type !== 'main_frame' && req.type !== 'sub_frame') continue;
    if ((t === 'allow' || t === 'allowAllRequests') && e.priority > allowPriority) allowPriority = e.priority;
    if (!winner || better(e, winner)) winner = e;
  }
  // The document's allowAllRequests acts as a matching rule at its priority.
  let inheritedWins = false;
  if (inherited && (!winner || inherited.priority > winner.priority || (inherited.priority === winner.priority && winner.rank > ACTION_RANK.allowAllRequests!))) {
    inheritedWins = true;
  }
  const type = inheritedWins ? 'allowAllRequests' : winner?.rule.action.type;
  const stops = type === 'block' || type === 'redirect' || type === 'upgradeScheme';
  const headers = stops
    ? []
    : headerRules.filter((e) => e.priority > allowPriority).sort((a, b) => b.priority - a.priority);
  let frameAllowAll: AllowAllFrame | null = null;
  if ((req.type === 'main_frame' || req.type === 'sub_frame') && !stops) {
    const own = matches
      .filter((e) => e.rule.action.type === 'allowAllRequests')
      .reduce<Entry | null>((best, e) => (!best || e.priority > best.priority ? e : best), null);
    const mine = own ? { rulesetId: own.rulesetId, ruleId: own.rule.id, priority: own.priority } : null;
    frameAllowAll = !mine ? inherited : !inherited || mine.priority >= inherited.priority ? mine : inherited;
  }
  return {
    winner: inheritedWins ? null : winner,
    inherited: inheritedWins ? inherited : null,
    allowPriority,
    headers,
    frameAllowAll,
  };
}

/**
 * Response stage: the highest-priority rule with a response-header condition
 * that matches, if it beats every allow rule of the request stage.
 */
export function decideResponse(
  indexes: RuleIndex[],
  req: NetRequest,
  allowPriority: number,
  headers: { name: string; value?: string }[],
): Entry | null {
  let best: Entry | null = null;
  for (const index of indexes) {
    for (const e of index.responseMatches(req)) {
      const c = e.rule.condition;
      if (c.responseHeaders && !headersMatch(c.responseHeaders, headers)) continue;
      if (c.excludedResponseHeaders && headersMatch(c.excludedResponseHeaders, headers)) continue;
      if (!(e.rule.action.type in ACTION_RANK)) continue;
      if (!best || better(e, best)) best = e;
    }
  }
  if (!best || best.priority <= allowPriority) return null;
  return best.rule.action.type === 'block' ? best : null;
}

// ── CNAME uncloaking ────────────────────────────────────────────────────────
//
// A tracker can hide behind a first-party name (`metrics.news.example` with a
// CNAME record pointing at `news.tracker.example`). Firefox's `dns` API gives
// the canonical name; a request that went ahead is then checked once more as
// `scheme://<canonical name>/`, and only a `block` decision counts. As in
// uBlock Origin: page requests, requests an exception let through, and
// canonical names of the same site are left alone, and only the origin is
// replayed, since paths of the first-party address mean nothing on the
// tracker's host.

const IP_V4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** Whether a request that was not blocked or redirected may be checked under its canonical name. */
export function canUncloak(req: NetRequest, decision: Decision): boolean {
  if (req.type === 'main_frame') return false;
  // An exception (allow, allowAllRequests, or the document's) settles the request.
  if (decision.winner || decision.inherited) return false;
  const host = req.host;
  return host.includes('.') && !host.includes(':') && !IP_V4.test(host) && !host.endsWith('.localhost') && !host.endsWith('.local');
}

/**
 * The canonical name worth checking for `host`, or null: none, the host
 * itself, or a name of the same site (a site's own CDN alias is no cloak).
 */
export function cloakedBy(host: string, canonicalName: string | null | undefined): string | null {
  if (!canonicalName) return null;
  const name = canonicalName.toLowerCase().replace(/\.$/, '');
  if (!name || name === host || IP_V4.test(name) || siteOf(name) === siteOf(host)) return null;
  return name;
}

/** The request as it would look at its canonical name (origin only). */
export function uncloakedRequest(req: NetRequest, cname: string): NetRequest {
  const url = `${req.scheme}://${cname}/`;
  return {
    ...req,
    url,
    lowerUrl: url,
    host: cname,
    hostSuffixes: suffixes(cname),
    thirdParty: req.initiatorHost !== undefined && siteOf(req.initiatorHost) !== siteOf(cname),
    tokens: new Set(url.match(TOKEN_RE) ?? []),
  };
}

/** The block rule that applies to the uncloaked request, if any. */
export function uncloakedBlock(indexes: RuleIndex[], req: NetRequest, inherited: AllowAllFrame | null): Entry | null {
  const d = decide(indexes, req, inherited);
  return d.winner?.rule.action.type === 'block' ? d.winner : null;
}

// ── Actions ─────────────────────────────────────────────────────────────────

/**
 * Where a redirect or upgradeScheme rule sends the request, or null when it
 * would not change the address. `extensionUrl` resolves an extension path.
 */
export function redirectTarget(e: Entry, req: NetRequest, extensionUrl: (path: string) => string): string | null {
  const action = e.rule.action;
  let target: string | null = null;
  if (action.type === 'upgradeScheme') {
    if (req.scheme === 'http') target = 'https' + req.url.slice(4);
    else if (req.scheme === 'ws') target = 'wss' + req.url.slice(2);
  } else if (action.type === 'redirect' && action.redirect) {
    const r = action.redirect;
    if (r.extensionPath !== undefined) target = extensionUrl(r.extensionPath);
    else if (r.url !== undefined) target = r.url;
    else if (r.regexSubstitution !== undefined) target = substitute(e, req.url, r.regexSubstitution);
    else if (r.transform) target = transformUrl(req.url, r.transform);
  }
  return target && target !== req.url ? target : null;
}

/** Chromium semantics: the matched part of the address is replaced, `\0`..`\9` name groups. */
function substitute(e: Entry, url: string, substitution: string): string | null {
  const re = patternOf(e);
  if (!re) return null;
  const m = re.exec(url);
  if (!m) return null;
  const out = substitution.replace(/\\(\\|\d)/g, (_, g: string) => (g === '\\' ? '\\' : (m[Number(g)] ?? '')));
  return url.slice(0, m.index) + out + url.slice(m.index + m[0].length);
}

export function transformUrl(url: string, t: UrlTransform): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (t.scheme !== undefined) {
    // URL refuses switching between special and other schemes; rebuild then.
    const next = new URL(`${t.scheme}:${u.href.slice(u.protocol.length)}`);
    u = next;
  }
  if (t.host !== undefined) u.hostname = t.host;
  if (t.port !== undefined) u.port = t.port;
  if (t.path !== undefined) u.pathname = t.path;
  if (t.username !== undefined) u.username = t.username;
  if (t.password !== undefined) u.password = t.password;
  if (t.query !== undefined) u.search = t.query;
  else if (t.queryTransform) {
    // Edit the raw query so untouched parameters keep their exact encoding.
    const remove = new Set(t.queryTransform.removeParams ?? []);
    const add = t.queryTransform.addOrReplaceParams ?? [];
    const decodeKey = (part: string) => {
      const k = part.split('=')[0]!;
      try {
        return decodeURIComponent(k.replace(/\+/g, ' '));
      } catch {
        return k;
      }
    };
    const parts = u.search.slice(1).split('&').filter((p) => p !== '');
    const done = new Set<number>();
    const kept: string[] = [];
    for (const part of parts) {
      const key = decodeKey(part);
      if (remove.has(key)) continue;
      const i = add.findIndex((a, j) => !done.has(j) && a.key === key);
      if (i !== -1) {
        done.add(i);
        kept.push(`${encodeURIComponent(add[i]!.key)}=${encodeURIComponent(add[i]!.value)}`);
      } else kept.push(part);
    }
    add.forEach((a, j) => {
      if (!done.has(j) && !a.replaceOnly) kept.push(`${encodeURIComponent(a.key)}=${encodeURIComponent(a.value)}`);
    });
    u.search = kept.length ? `?${kept.join('&')}` : '';
  }
  if (t.fragment !== undefined) u.hash = t.fragment;
  return u.href;
}

export interface HttpHeader {
  name: string;
  value?: string;
}

/**
 * Applies modifyHeaders rules (highest priority first) to request or
 * response headers. Once a rule sets or removes a header, lower rules leave
 * it alone; appends add up. Returns null when nothing changed.
 */
export function modifyHeaders(headers: HttpHeader[], rules: Entry[], which: 'requestHeaders' | 'responseHeaders'): HttpHeader[] | null {
  let out = headers;
  let changed = false;
  const settled = new Set<string>();
  for (const e of rules) {
    for (const h of e.rule.action[which] ?? []) {
      const name = h.header.toLowerCase();
      if (settled.has(name)) continue;
      if (h.operation === 'remove') {
        out = out.filter((x) => x.name.toLowerCase() !== name);
        settled.add(name);
      } else if (h.operation === 'set') {
        out = [...out.filter((x) => x.name.toLowerCase() !== name), { name: h.header, value: h.value ?? '' }];
        settled.add(name);
      } else {
        out = [...out, { name: h.header, value: h.value ?? '' }];
      }
      changed = true;
    }
  }
  return changed ? out : null;
}

// ── Frames ──────────────────────────────────────────────────────────────────

/** `allowAllRequests` carried by documents, per tab and frame. */
export class FrameAllowances {
  private tabs = new Map<number, Map<number, AllowAllFrame | null>>();

  set(tabId: number, frameId: number, value: AllowAllFrame | null): void {
    let frames = this.tabs.get(tabId);
    if (!frames) this.tabs.set(tabId, (frames = new Map()));
    // A new top-level page starts afresh.
    if (frameId === 0) frames.clear();
    frames.set(frameId, value);
  }

  /** The allowance of a document, or of the nearest ancestor that has one recorded. */
  get(tabId: number, frameId: number, ancestors: number[] = []): AllowAllFrame | null {
    const frames = this.tabs.get(tabId);
    if (!frames) return null;
    for (const id of [frameId, ...ancestors]) {
      const v = frames.get(id);
      if (v !== undefined) return v;
    }
    return null;
  }

  dropTab(tabId: number): void {
    this.tabs.delete(tabId);
  }
}

/** Matched rules of one tab, for `getMatchedRules` (newest last, capped). */
export interface MatchedRule {
  rulesetId: string;
  ruleId: number;
  tabId: number;
  timeStamp: number;
  /** What the rule did: matches of exceptions and header rules are not blocks. */
  action: string;
  /** Canonical name the request was blocked under (CNAME uncloaking). */
  cname?: string;
}

export const MATCHES_PER_TAB = 5000;

export function noteMatch(list: MatchedRule[], m: MatchedRule): void {
  list.push(m);
  if (list.length > MATCHES_PER_TAB) list.splice(0, list.length - MATCHES_PER_TAB);
}

/** Whether a regular expression is usable in a rule (the API's `isRegexSupported`). */
export function regexSupport(regex: string, caseSensitive = false): { isSupported: boolean; reason?: string } {
  if (regex.length > 2048) return { isSupported: false, reason: 'memoryLimitExceeded' };
  try {
    new RegExp(regex, caseSensitive ? '' : 'i');
    return { isSupported: true };
  } catch {
    return { isSupported: false, reason: 'syntaxError' };
  }
}

/** Whether a rule is usable here (the API refuses the whole update otherwise). */
export function validateRule(rule: NetRule): string | null {
  if (!Number.isInteger(rule.id) || rule.id < 1) return `Rule with id ${rule.id}: invalid id`;
  if (!rule.action || typeof rule.action.type !== 'string') return `Rule with id ${rule.id}: missing action`;
  if (!(rule.action.type in ACTION_RANK) && rule.action.type !== 'modifyHeaders') {
    return `Rule with id ${rule.id}: unknown action ${rule.action.type}`;
  }
  const c = rule.condition ?? {};
  if (c.urlFilter !== undefined && c.regexFilter !== undefined) return `Rule with id ${rule.id}: urlFilter and regexFilter`;
  if (c.regexFilter !== undefined && !regexSupport(c.regexFilter, c.isUrlFilterCaseSensitive).isSupported) {
    return `Rule with id ${rule.id}: unsupported regexFilter`;
  }
  return null;
}

/** Applies an update to a rule list by id, the way `updateDynamicRules` does. */
export function applyRuleUpdate(
  current: NetRule[],
  update: { removeRuleIds?: number[]; addRules?: NetRule[] },
): NetRule[] {
  const remove = new Set(update.removeRuleIds ?? []);
  const add = update.addRules ?? [];
  const kept = current.filter((r) => !remove.has(r.id));
  const ids = new Set(kept.map((r) => r.id));
  for (const r of add) {
    const problem = validateRule(r);
    if (problem) throw new Error(problem);
    if (ids.has(r.id)) throw new Error(`Rule with id ${r.id} does not have a unique ID`);
    ids.add(r.id);
  }
  return [...kept, ...add];
}

