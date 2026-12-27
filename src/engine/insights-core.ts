/**
 * Privacy report: data model and the pure parts (shared by the background,
 * which records, and the dashboard, which summarises).
 *
 * For every third-party request an ad or tracker list blocked, the background
 * adds the request's domain and the page's site to a bucket for that day. The
 * page's site is kept only as a short salted hash, so the report can say on how
 * many sites a company tried to follow you without keeping a list of the sites
 * you visited. Buckets older than `KEEP_DAYS` are dropped. Everything stays in
 * `storage.local` under `insights`; nothing is sent anywhere.
 *
 * Domains are grouped by owner in the dashboard (`summarizeWeek`) with Velum's
 * own map (`src/lists/entities.ts`), so a better map also improves past weeks.
 */
import { categorize } from './categories';
import { domainOf, hostMatches, siteOf } from './dnr-match';
import type { LogEntry, TabLog } from './request-log-core';

export const INSIGHTS_KEY = 'insights';
/** Days of history kept: this week, the week before and a margin. */
export const KEEP_DAYS = 35;
/** Most site hashes kept per domain and day; requests are still counted beyond it. */
export const MAX_SITES = 200;
/** Most domains kept per day; further domains are counted in `blocked` only. */
export const MAX_DOMAINS = 1000;

/** Rough, conservative estimates per blocked request, shared with the Overview. */
export const KB_PER_REQUEST = 25;
export const MS_PER_REQUEST = 40;

export interface DomainDay {
  /** Requests blocked. */
  n: number;
  /** Hashes of the sites they were blocked on (`siteHash`). */
  s: string[];
}

export interface InsightsDay {
  /** Third-party requests blocked by ad and tracker lists. */
  blocked: number;
  /** By blocked domain (`trackerKey`). */
  domains: Record<string, DomainDay>;
}

export interface Insights {
  v: 1;
  /** Random, local: hashes cannot be compared across browsers or after “Clear”. */
  salt: string;
  /** When recording started (ms epoch). */
  since: number;
  /** By local date, `YYYY-MM-DD`. */
  days: Record<string, InsightsDay>;
}

/** One blocked request, as the background hands it over. */
export interface BlockEvent {
  /** When the request started (ms epoch). */
  t: number;
  /** `trackerKey` of the request host. */
  domain: string;
  /** `siteOf` the page's host. */
  site: string;
}

export function newInsights(now: number, salt: string): Insights {
  return { v: 1, salt, since: now, days: {} };
}

export function randomSalt(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Hosting suffixes shared by unrelated customers: a blocked host there is
 * shown on its own, not as the hosting company (`d1x.cloudfront.net` is not
 * Amazon tracking you).
 */
const SHARED_HOSTING = [
  'cloudfront.net',
  'amazonaws.com',
  'akamaihd.net',
  'akamaized.net',
  'edgekey.net',
  'edgesuite.net',
  'azureedge.net',
  'azurewebsites.net',
  'windows.net',
  'fastly.net',
  'b-cdn.net',
  'herokuapp.com',
  'netlify.app',
  'vercel.app',
  'pages.dev',
  'workers.dev',
  'github.io',
  'appspot.com',
  'firebaseapp.com',
  'web.app',
  'blogspot.com',
];

/** The domain a blocked request is filed under: its registrable domain, or the whole host on shared hosting. */
export function trackerKey(host: string): string {
  return SHARED_HOSTING.some((d) => hostMatches(host, d)) ? host : domainOf(host);
}

/** Local calendar date of `t`, `YYYY-MM-DD`. */
export function dayKey(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Short salted hash of a site (FNV-1a, 32 bits): enough to count distinct sites, not to keep them. */
export function siteHash(salt: string, site: string): string {
  let h = 0x811c9dc5;
  const s = `${salt}|${site}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function hostOf(url: string): string | undefined {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'ws:' || u.protocol === 'wss:'
      ? u.hostname || undefined
      : undefined;
  } catch {
    return undefined;
  }
}

/** Whether an entry is a block the report counts: a subresource an ad or tracker list blocked or redirected. */
function counts(e: LogEntry): boolean {
  return (
    (e.outcome === 'blocked' || e.outcome === 'redirected') &&
    e.type !== 'main_frame' &&
    e.rule !== undefined &&
    !e.inReport &&
    categorize(e.rule.rulesetId) !== 'other' &&
    categorize(e.rule.rulesetId) !== 'annoyances'
  );
}

/**
 * Takes the blocks of a tab's log not yet handed to the report, marking them
 * (`inReport`) so a later flush does not count them again. Only third-party
 * requests count: those whose registrable domain is not the page's. The report
 * is kept on disk, so pages of private windows give nothing.
 */
export function takeBlocks(log: TabLog): BlockEvent[] {
  const pageHost = hostOf(log.pageUrl);
  if (!pageHost || log.private) return [];
  const site = siteOf(pageHost);
  const out: BlockEvent[] = [];
  for (const e of log.entries) {
    if (!counts(e)) continue;
    e.inReport = true;
    // A CNAME-cloaked tracker counts under its real host.
    const host = e.rule?.cname ?? hostOf(e.url);
    if (!host || siteOf(host) === site) continue;
    out.push({ t: e.t, domain: trackerKey(host), site });
  }
  return out;
}

/** Adds blocks to the report and drops days older than `KEEP_DAYS`. Mutates and returns `data`. */
export function addBlocks(data: Insights, events: BlockEvent[], now: number): Insights {
  for (const ev of events) {
    const key = dayKey(ev.t);
    const day = (data.days[key] ??= { blocked: 0, domains: {} });
    day.blocked++;
    let d = day.domains[ev.domain];
    if (!d) {
      if (Object.keys(day.domains).length >= MAX_DOMAINS) continue;
      d = day.domains[ev.domain] = { n: 0, s: [] };
    }
    d.n++;
    const h = siteHash(data.salt, ev.site);
    if (d.s.length < MAX_SITES && !d.s.includes(h)) d.s.push(h);
  }
  const keep = new Set(lastDays(now, KEEP_DAYS));
  for (const key of Object.keys(data.days)) if (!keep.has(key)) delete data.days[key];
  return data;
}

/** The `count` local dates ending with the one of `now`, oldest first. */
export function lastDays(now: number, count: number): string[] {
  const d = new Date(now);
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    out.push(dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - i, 12).getTime()));
  }
  return out;
}

export interface CompanyRow {
  /** Company name, or the domain when no company in the map owns it. */
  name: string;
  /** Whether `name` is a company from the map. */
  known: boolean;
  /** Blocked domains seen this week, by requests. */
  domains: string[];
  requests: number;
  /** Distinct sites it was blocked on this week. */
  sites: number;
}

export interface WeekSummary {
  /** The seven days, oldest first. */
  days: { date: string; blocked: number }[];
  blocked: number;
  /** Requests blocked the week before, or `null` when recording started this week. */
  previousBlocked: number | null;
  /** Distinct sites with blocks this week (up to `MAX_SITES` per domain and day). */
  sites: number;
  /** Companies (and unknown domains), most sites first. */
  companies: CompanyRow[];
  savedMb: number;
  savedMinutes: number;
}

export interface EntityLike {
  name: string;
  domains: string[];
}

/** Owner lookup by registrable domain, walking up the labels (`a.b.example.com` → `example.com`). */
export function ownerIndex(entities: EntityLike[]): (domain: string) => string | undefined {
  const map = new Map<string, string>();
  for (const e of entities) for (const d of e.domains) map.set(d, e.name);
  return (domain) => {
    for (let d = domain; ; ) {
      const name = map.get(d);
      if (name) return name;
      const dot = d.indexOf('.');
      if (dot < 0) return undefined;
      d = d.slice(dot + 1);
    }
  };
}

export function estimateSavings(blocked: number): { mb: number; minutes: number } {
  return { mb: (blocked * KB_PER_REQUEST) / 1024, minutes: (blocked * MS_PER_REQUEST) / 60_000 };
}

/** The last seven days, grouped by owner. */
export function summarizeWeek(data: Insights, entities: EntityLike[], now: number): WeekSummary {
  const owner = ownerIndex(entities);
  const dates = lastDays(now, 14);
  const previous = dates.slice(0, 7);
  const week = dates.slice(7);

  const rows = new Map<string, { known: boolean; domains: Map<string, number>; requests: number; sites: Set<string> }>();
  const allSites = new Set<string>();
  const days = week.map((date) => {
    const day = data.days[date];
    for (const [domain, d] of Object.entries(day?.domains ?? {})) {
      const company = owner(domain);
      const name = company ?? domain;
      let row = rows.get(name);
      if (!row) rows.set(name, (row = { known: company !== undefined, domains: new Map(), requests: 0, sites: new Set() }));
      row.requests += d.n;
      row.domains.set(domain, (row.domains.get(domain) ?? 0) + d.n);
      for (const s of d.s) {
        row.sites.add(s);
        allSites.add(s);
      }
    }
    return { date, blocked: day?.blocked ?? 0 };
  });

  const blocked = days.reduce((sum, d) => sum + d.blocked, 0);
  const startedBefore = data.since < new Date(`${week[0]}T00:00:00`).getTime();
  const previousBlocked = startedBefore ? previous.reduce((sum, date) => sum + (data.days[date]?.blocked ?? 0), 0) : null;
  const companies = [...rows]
    .map(([name, r]) => ({
      name,
      known: r.known,
      domains: [...r.domains].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([d]) => d),
      requests: r.requests,
      sites: r.sites.size,
    }))
    .sort((a, b) => b.sites - a.sites || b.requests - a.requests || a.name.localeCompare(b.name));
  const saved = estimateSavings(blocked);
  return { days, blocked, previousBlocked, sites: allSites.size, companies, savedMb: saved.mb, savedMinutes: saved.minutes };
}

/** Light shape check for data read back from storage (written only by Velum, but may be from an older build). */
export function isInsights(v: unknown): v is Insights {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Partial<Insights>;
  return o.v === 1 && typeof o.salt === 'string' && typeof o.since === 'number' && typeof o.days === 'object' && o.days !== null;
}
