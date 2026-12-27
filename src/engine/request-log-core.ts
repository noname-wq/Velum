/**
 * Request log: data model and the pure parts of request attribution.
 *
 * The background records every request of a tab from `webRequest` events and
 * pairs blocked, redirected and excepted requests with the DNR rule matches
 * the browser reports (`getMatchedRules`). The log lives only in
 * `storage.session`: it never touches disk and is gone when the tab closes.
 */
import { emptyCounts, tally, type MatchCounts } from './categories';
import { matchedRequestDomain, matchesCondition, type MatchRequest, type ResourceType, type Rule } from './dnr-match';

export type Outcome =
  /** Still loading. */
  | 'pending'
  | 'allowed'
  | 'blocked'
  /** Answered with a bundled resource (`$redirect`). */
  | 'redirected'
  /** Failed for reasons other than Velum (network error, aborted). */
  | 'failed';

export interface RuleRef {
  /** DNR ruleset id (`<category>-<listId>`), or `_dynamic` / `_session`. */
  rulesetId: string;
  ruleId: number;
  /** Time of the browser's match record, so a record explains one request only. */
  at: number;
  /** For rules merged from many `||host^` filters: the domain that matched. */
  domain?: string;
  /** The rule could not be confirmed against the URL; paired by time only. */
  approximate?: true;
  /**
   * A filter-update rule: `rulesetId` names the list it came from and `ruleId`
   * is its dynamic rule id.
   */
  update?: true;
  /**
   * A rule of the user's own filters: `rulesetId` names the source
   * (`user-<id>`) and `ruleId` is its dynamic rule id.
   */
  user?: true;
  /**
   * Firefox: the canonical name (CNAME) the request was blocked under; the
   * rule matched that host, not the one in the address.
   */
  cname?: string;
  /**
   * A tab the page opened, closed by this `$popup` filter (`popups.ts`). Such filters are
   * no network rules: `ruleId` is the filter's place in its source.
   */
  popup?: string;
}

export interface LogEntry {
  /** `webRequest` request id. */
  id: string;
  /** Start time (ms epoch). */
  t: number;
  url: string;
  type: ResourceType;
  method: string;
  frameId: number;
  /** Host of the requesting document. */
  initiator?: string;
  outcome: Outcome;
  /** Rule that blocked or redirected the request, or the exception that let it through. */
  rule?: RuleRef;
  /** Chromium: blocked, but by no rule of Velum's (another extension did it). */
  foreign?: true;
  /** Already counted in the privacy report (`takeBlocks` in `insights-core.ts`). */
  inReport?: true;
}

export interface TabLog {
  tabId: number;
  /** URL of the top-level page the log belongs to. */
  pageUrl: string;
  /** When the page started loading (ms epoch). */
  startedAt: number;
  entries: LogEntry[];
  /** Older entries dropped to stay within `MAX_ENTRIES`. */
  dropped: number;
  /** Velum's blocks among the dropped entries. */
  droppedCounts?: MatchCounts;
  /** The tab is in a private window: nothing of this log may be kept on disk (`private-tabs.ts`). */
  private?: true;
}

export interface RuleMatch {
  rulesetId: string;
  ruleId: number;
  timeStamp: number;
  /** Tab of the request; -1 once its page was left. */
  tabId?: number;
  /** See `RuleRef.update`. */
  update?: true;
  /** See `RuleRef.user`. */
  user?: true;
  /** See `RuleRef.cname`. */
  cname?: string;
  /** Not known to be this page's: explains a request only when the rule fits it. */
  unsure?: true;
}

/** Most entries kept per tab; older ones are dropped first. */
export const MAX_ENTRIES = 1000;
/** Longest URL stored; longer ones are cut (data: URLs, tracking payloads). */
export const MAX_URL_LENGTH = 1024;
/** How far apart a rule match and its request may be. */
export const MATCH_WINDOW_MS = 5000;
/** Entries still unexplained after this long are no longer retried. */
export const ATTRIBUTION_TTL_MS = 30_000;
/**
 * Chromium keeps the matches of pages that were left for five minutes; its
 * blocks and redirects wait for their rule about as long.
 */
export const READ_TTL_MS = 4.5 * 60_000;

export const logKey = (tabId: number) => `log:${tabId}`;
export const isLogKey = (key: string) => key.startsWith('log:');

export function newTabLog(tabId: number, pageUrl: string, startedAt: number): TabLog {
  return { tabId, pageUrl: clipUrl(pageUrl), startedAt, entries: [], dropped: 0 };
}

export function clipUrl(url: string): string {
  return url.length > MAX_URL_LENGTH ? `${url.slice(0, MAX_URL_LENGTH)}…` : url;
}

const FINAL: ReadonlySet<Outcome> = new Set(['blocked', 'redirected']);

function merge(prev: LogEntry, next: LogEntry): LogEntry {
  // A block or redirect is final; later events for the request id do not undo it.
  const outcome = FINAL.has(prev.outcome) ? prev.outcome : next.outcome;
  return { ...prev, ...next, t: prev.t, outcome };
}

/** Adds or updates an entry by request id, keeping the log within `MAX_ENTRIES`. */
export function upsertEntry(log: TabLog, entry: LogEntry): void {
  // Updates are almost always for recent requests: search from the end.
  for (let i = log.entries.length - 1; i >= 0; i--) {
    if (log.entries[i]!.id === entry.id) {
      log.entries[i] = merge(log.entries[i]!, entry);
      return;
    }
  }
  log.entries.push(entry);
  if (log.entries.length > MAX_ENTRIES) {
    dropOldest(log, log.entries.length - MAX_ENTRIES);
  }
}

/** Drops the oldest `n` entries, keeping count of Velum's blocks among them. */
export function dropOldest(log: TabLog, n: number): void {
  const gone = log.entries.splice(0, n);
  log.dropped += gone.length;
  log.droppedCounts = countBlocks({ entries: gone, droppedCounts: log.droppedCounts });
}

/** Whether Velum blocked the request or answered it with a bundled resource. */
export const isOwnBlock = (e: LogEntry) => FINAL.has(e.outcome) && !e.foreign;

/** Requests of a page blocked by Velum, by category (`other` while the rule is not known). */
export function countBlocks(log: Pick<TabLog, 'entries' | 'droppedCounts'>): MatchCounts {
  const counts = tally(log.entries.filter(isOwnBlock).map((e) => ({ rulesetId: e.rule?.rulesetId ?? '' })));
  const gone = log.droppedCounts ?? emptyCounts();
  for (const k of Object.keys(counts) as (keyof MatchCounts)[]) counts[k] += gone[k];
  return counts;
}

/** Chromium: whether a block or redirect still waits for a read of the matched rules. */
export const awaitsRead = (e: LogEntry, now: number) => isOwnBlock(e) && !e.rule && e.t > now - READ_TTL_MS;

/** Chromium: whether naming an exception could use a read started after `covered`. */
export const wantsRead = (e: LogEntry, covered: number, now: number) =>
  e.outcome === 'allowed' && !e.rule && e.t > covered && e.t > now - READ_TTL_MS;

/** Matches are recorded as requests start; leave some room around the start of a read. */
const READ_SLACK_MS = 250;

/**
 * After a read that started at `readAt`: blocks it should have explained but
 * did not are another extension's (Chromium reports the same error for them).
 */
export function markForeign(log: TabLog, readAt: number): void {
  for (const e of log.entries) if (awaitsRead(e, readAt) && e.t < readAt - READ_SLACK_MS) e.foreign = true;
}

/**
 * The matches that can belong to an open page. Chromium files a page's first
 * requests under the page before it when they overtake the navigation, and
 * matches of pages that were left lose their tab (`tabId` -1).
 */
export function matchesOfPage(log: Pick<TabLog, 'tabId' | 'startedAt'>, matches: RuleMatch[]): RuleMatch[] {
  return matches.flatMap((m): RuleMatch[] =>
    m.tabId === log.tabId ? [m] : m.tabId === -1 && m.timeStamp >= log.startedAt ? [{ ...m, unsure: true }] : [],
  );
}

/** Which rule actions explain an outcome. */
function compatible(outcome: Outcome, entry: LogEntry, action: string): boolean {
  switch (outcome) {
    case 'blocked':
    case 'failed':
      return action === 'block';
    case 'redirected':
      // Firefox: a blocked request that got the resource of a `$redirect-rule` filter instead.
      return action === 'redirect' || action === 'upgradeScheme' || action === 'block';
    case 'allowed':
      return action === 'allow' || (action === 'allowAllRequests' && (entry.type === 'main_frame' || entry.type === 'sub_frame'));
    default:
      return false;
  }
}

/**
 * Entries still waiting for a rule: blocks and redirects, allowed ones an
 * exception may explain, and failures that may turn out to be blocks.
 */
export function needsRule(e: LogEntry): boolean {
  return !e.rule && !e.foreign && e.outcome !== 'pending';
}

/**
 * Pairs entries with rule matches. Each match explains at most one request
 * (Chromium records one match per request), so matches already used by
 * attributed entries are skipped. For every entry, candidate matches within
 * `MATCH_WINDOW_MS` whose action fits the outcome are checked against the
 * request; the closest in time that matches wins. Blocks and redirects fall
 * back to the closest compatible match (marked `approximate`), since the
 * browser did apply some rule to them.
 *
 * Mutates `log.entries`; returns how many entries got a rule.
 */
export function attribute(
  log: TabLog,
  matches: RuleMatch[],
  ruleOf: (m: RuleMatch) => Rule | undefined,
  /** Entries older than this (ms epoch) are left as they are. */
  notBefore = 0,
): number {
  const key = (m: { rulesetId: string; ruleId: number }, at: number) => `${m.rulesetId}:${m.ruleId}:${at}`;
  const pool = [...matches].sort((a, b) => a.timeStamp - b.timeStamp);
  // One rule may match several requests in the same millisecond, so matches are taken one by one.
  const used = new Set<RuleMatch>();
  const taken = new Map<string, number>();
  for (const { rule } of log.entries) if (rule) taken.set(key(rule, rule.at), (taken.get(key(rule, rule.at)) ?? 0) + 1);
  for (const m of pool) {
    const left = taken.get(key(m, m.timeStamp)) ?? 0;
    if (!left) continue;
    taken.set(key(m, m.timeStamp), left - 1);
    used.add(m);
  }

  let assigned = 0;
  for (const entry of log.entries) {
    if (!needsRule(entry) || entry.t < notBefore) continue;
    let host: string;
    try {
      host = new URL(entry.url).hostname;
    } catch {
      continue;
    }
    const req: MatchRequest = { url: entry.url, type: entry.type, initiatorHost: entry.initiator, method: entry.method };
    let best: { m: RuleMatch; rule: Rule | undefined; exact: boolean; dt: number } | null = null;
    for (const m of pool) {
      const dt = Math.abs(m.timeStamp - entry.t);
      if (dt > MATCH_WINDOW_MS || used.has(m)) continue;
      const rule = ruleOf(m);
      if (!rule || !compatible(entry.outcome, entry, rule.action.type)) continue;
      // A CNAME block matched the canonical name, checked as its origin only.
      const at = m.cname ? { ...req, url: uncloakedUrl(entry.url, m.cname) } : req;
      const exact = matchesCondition(rule.condition, at) || rule.action.type === 'allowAllRequests';
      if (!exact && entry.outcome === 'redirected' && rule.action.type === 'block') continue;
      if (!exact && (m.unsure || (entry.outcome !== 'blocked' && entry.outcome !== 'redirected'))) continue;
      if (!best || (exact && !best.exact) || (exact === best.exact && dt < best.dt)) best = { m, rule, exact, dt };
    }
    if (!best) continue;
    // Firefox reports extension blocks as generic aborts; a matching block rule settles it.
    if (entry.outcome === 'failed') {
      if (!best.exact) continue;
      entry.outcome = 'blocked';
    }
    used.add(best.m);
    const domain = best.rule ? matchedRequestDomain(best.rule.condition, best.m.cname ?? host) : undefined;
    entry.rule = {
      rulesetId: best.m.rulesetId,
      ruleId: best.m.ruleId,
      at: best.m.timeStamp,
      ...(domain && (best.rule?.condition.requestDomains?.length ?? 0) > 1 ? { domain } : {}),
      ...(best.exact ? {} : { approximate: true as const }),
      ...(best.m.update ? { update: true as const } : {}),
      ...(best.m.user ? { user: true as const } : {}),
      ...(best.m.cname ? { cname: best.m.cname } : {}),
    };
    assigned++;
  }
  return assigned;
}

/** The address a request is matched at under its canonical name (`scheme://cname/`). */
export function uncloakedUrl(url: string, cname: string): string {
  const scheme = url.slice(0, Math.max(0, url.indexOf(':'))) || 'https';
  return `${scheme}://${cname}/`;
}

/** Fills `{host}` in the source of a merged rule. */
export function filterText(source: string | undefined, rule: RuleRef): string | undefined {
  if (!source) return undefined;
  return rule.domain ? source.replace('{host}', rule.domain) : source;
}

export interface LogSummary {
  total: number;
  blocked: number;
  redirected: number;
  allowed: number;
  excepted: number;
}

export function summarize(entries: LogEntry[]): LogSummary {
  const s: LogSummary = { total: entries.length, blocked: 0, redirected: 0, allowed: 0, excepted: 0 };
  for (const e of entries) {
    if (e.outcome === 'blocked') s.blocked++;
    else if (e.outcome === 'redirected') s.redirected++;
    else if (e.outcome === 'allowed') {
      s.allowed++;
      if (e.rule) s.excepted++;
    }
  }
  return s;
}
