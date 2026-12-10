/**
 * Reports to filter-list maintainers: the text of an issue and the address
 * of the list's tracker with that text filled in.
 *
 * Velum never sends a report itself. The report page shows the text, lets
 * the user edit it, and opens the tracker only when the user asks; the issue
 * is filed, or not, by the user on the tracker's own page. This module is pure
 * and shared by the dashboard, the popup and the background.
 */
import { CATALOG, rulesetIdFor, type FilterList, type ReportTracker } from '../lists/catalog';

export type ReportKind =
  /** Something the lists should hide or block but did not (from the zapper). */
  | 'missed'
  /** The page breaks because of a list (from “Fix this site”). */
  | 'breakage'
  /** A site wrongly listed as dangerous (from the warning page). */
  | 'dangerous';

/** What part of Velum “Fix this site” found to break the page. */
export type BreakagePart = 'requests' | 'cosmetics' | 'scriptlets' | 'autoReject';

/** What the report page is opened with (the `#/report?…` parameters). */
export interface ReportRequest {
  kind: ReportKind;
  /** Address of the page, as the browser had it. */
  page: string;
  /** Ruleset ids of the lists that likely need the change, most likely first. */
  lists: string[];
  /** Breakage: the part of Velum that breaks the page. */
  part?: BreakagePart;
  /** Breakage of `requests`: the request host whose blocking breaks the page. */
  host?: string;
  /** Missed: the element-hiding selectors the user picked with the zapper. */
  selectors?: string[];
  /** Tab the report is about, to look up the filters that blocked `host`. */
  tab?: number;
}

/** Selectors a zapper report carries at most. */
export const MAX_REPORT_SELECTORS = 20;
/** Longest tracker address Velum opens; past it the text is copied instead. */
export const MAX_TRACKER_URL = 7500;

const KINDS: readonly ReportKind[] = ['missed', 'breakage', 'dangerous'];
const PARTS: readonly BreakagePart[] = ['requests', 'cosmetics', 'scriptlets', 'autoReject'];

/** The catalogue list behind a ruleset id, when it has a public tracker. */
export function reportableList(rulesetId: string): (FilterList & { report: ReportTracker }) | undefined {
  const list = CATALOG.find((l) => rulesetIdFor(l) === rulesetId);
  return list?.report ? (list as FilterList & { report: ReportTracker }) : undefined;
}

/** `https://host/path` of an http(s) address, without query string or fragment (which may carry tokens). */
export function pageAddress(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return `${u.origin}${u.pathname}`;
  } catch {
    return null;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

// ── The report page's address ───────────────────────────────────────────────

/** `report?…`, the dashboard route of a report (open it with `openDashboard` or `dashboard.html#/`). */
export function reportRoute(req: ReportRequest): string {
  const p = new URLSearchParams({ kind: req.kind, page: req.page });
  if (req.lists.length) p.set('lists', req.lists.join(','));
  if (req.part) p.set('part', req.part);
  if (req.host) p.set('host', req.host);
  if (req.tab !== undefined) p.set('tab', String(req.tab));
  for (const s of req.selectors ?? []) p.append('selector', s);
  return `report?${p}`;
}

/** Reads the report page's parameters; null when they do not describe a report. */
export function parseReportRoute(params: URLSearchParams): ReportRequest | null {
  const kind = params.get('kind') as ReportKind;
  const page = params.get('page') ?? '';
  if (!KINDS.includes(kind) || !pageAddress(page)) return null;
  const req: ReportRequest = {
    kind,
    page,
    lists: (params.get('lists') ?? '').split(',').filter((id) => CATALOG.some((l) => rulesetIdFor(l) === id)),
  };
  const part = params.get('part') as BreakagePart;
  if (kind === 'breakage' && PARTS.includes(part)) req.part = part;
  const host = params.get('host');
  if (kind === 'breakage' && host && /^[a-z0-9.-]+$/i.test(host)) req.host = host.toLowerCase();
  const tab = Number(params.get('tab'));
  if (Number.isInteger(tab) && tab > 0) req.tab = tab;
  const selectors = params.getAll('selector').filter((s) => s.length > 0 && s.length <= 500);
  if (kind === 'missed' && selectors.length) req.selectors = selectors.slice(0, MAX_REPORT_SELECTORS);
  return req;
}

// ── The issue ───────────────────────────────────────────────────────────────

export interface ReportDraft {
  kind: ReportKind;
  /** Page address the user agreed to share. */
  page: string;
  /** List the report goes to. */
  list: string;
  /** The user's own description. */
  details: string;
  part?: BreakagePart;
  host?: string;
  /** Filters involved: suggested hiding filters (missed) or the filters that blocked `host` (breakage). */
  filters: string[];
  /** For example `Chrome 143`. */
  browser: string;
  /** Velum's version, for example `0.7.0`. */
  version: string;
}

/** What the user is asked to describe, per kind, as a starting text. */
export function defaultDetails(req: Pick<ReportRequest, 'kind' | 'part'>): string {
  if (req.kind === 'missed') return 'An ad or annoyance is still shown on this page.';
  if (req.kind === 'dangerous') return 'This site is not malicious, but it is blocked as dangerous.';
  return 'The page does not work properly while the list is enabled.';
}

const PART_TEXT: Record<BreakagePart, string> = {
  requests: 'blocking requests to',
  cosmetics: 'element hiding',
  scriptlets: 'scriptlets',
  autoReject: 'automatic cookie-banner rejection',
};

export function reportTitle(d: Pick<ReportDraft, 'kind' | 'page'>): string {
  const host = hostOf(d.page);
  if (d.kind === 'missed') return `${host}: missed ad or annoyance`;
  if (d.kind === 'dangerous') return `${host}: false positive, site is not malicious`;
  return `${host}: site breakage`;
}

/** Markdown body of the issue. Addresses are in code spans, so they are neither linked nor previewed. */
export function reportBody(d: ReportDraft): string {
  const out = ['### Page', '', `\`${d.page}\``, '', '### What happens', '', d.details.trim() || defaultDetails(d), ''];
  if (d.kind === 'breakage' && d.part) {
    const what = d.part === 'requests' && d.host ? `${PART_TEXT.requests} \`${d.host}\`` : PART_TEXT[d.part];
    out.push(`The page works again when only ${what} is turned off for it (found by bisection, one part at a time).`, '');
  }
  if (d.filters.length) {
    out.push(d.kind === 'missed' ? '### Suggested filters' : '### Filters involved', '', '```adblock', ...d.filters, '```', '');
  }
  out.push(
    '### Environment',
    '',
    `- Filter list: ${d.list}`,
    `- Browser: ${d.browser}`,
    `- Content blocker: Velum ${d.version}, with no other content blocker running`,
    '',
    '<!-- Screenshots help: drag them here. Remove anything private first. -->',
  );
  return out.join('\n');
}

/** Hiding filters for selectors picked on a page: `host##selector`. */
export function hidingFilters(page: string, selectors: readonly string[]): string[] {
  const host = hostOf(page).replace(/^www\./, '');
  return selectors.map((s) => `${host}##${s}`);
}

// ── The tracker ─────────────────────────────────────────────────────────────

export interface TrackerLink {
  /** Address of the tracker's new-issue form, with as much of the report as it takes. */
  url: string;
  /** The form takes the title only: the body must be pasted by the user. */
  pasteBody: boolean;
  /** Name of the site, for the button: `GitHub`, `GitLab`. */
  site: string;
}

/**
 * The new-issue address for a report. GitHub fills markdown templates from
 * `body` and issue forms from field ids; GitLab from `issue[title]` and
 * `issue[description]`. When the address would be too long, the body is left
 * for the user to paste.
 */
export function trackerLink(tracker: ReportTracker, issue: { title: string; body: string; page: string }): TrackerLink {
  const { title, body, page } = issue;
  const build = (withBody: boolean): string => {
    if (tracker.site === 'gitlab') {
      const p = new URLSearchParams({ 'issue[title]': title });
      if (withBody) p.set('issue[description]', body);
      return `https://gitlab.com/${tracker.repo}/-/issues/new?${p}`;
    }
    const p = new URLSearchParams();
    if (tracker.template) p.set('template', tracker.template);
    p.set('title', title);
    if (tracker.pageField) p.set(tracker.pageField, page);
    if (withBody && tracker.bodyField) p.set(tracker.bodyField, body);
    return `https://github.com/${tracker.repo}/issues/new?${p}`;
  };
  const site = tracker.site === 'gitlab' ? 'GitLab' : 'GitHub';
  const takesBody = tracker.site === 'gitlab' || !!tracker.bodyField;
  const full = build(takesBody);
  if (takesBody && full.length <= MAX_TRACKER_URL) return { url: full, pasteBody: false, site };
  return { url: build(false), pasteBody: true, site };
}

/** `Chrome 143`, `Edge 143`, `Firefox 146` from a user agent string. */
export function browserLabel(userAgent: string): string {
  for (const [re, name] of [
    [/Edg\/(\d+)/, 'Edge'],
    [/OPR\/(\d+)/, 'Opera'],
    [/Firefox\/(\d+)/, 'Firefox'],
    [/Chrome\/(\d+)/, 'Chrome'],
  ] as const) {
    const m = re.exec(userAgent);
    if (m) return `${name} ${m[1]}`;
  }
  return 'Unknown browser';
}
