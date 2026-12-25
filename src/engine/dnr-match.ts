/**
 * Local evaluation of DNR rule conditions against a request.
 *
 * Chromium tells an extension *which* rules matched in a tab
 * (`getMatchedRules`) but not *which request* each match belongs to. The
 * request log pairs the two: it checks the candidate rules against a request
 * with this matcher. It is used only to attribute matches the browser already
 * reported, so it favours simplicity over a full index.
 */

/** DNR resource types (Chromium names). */
export type ResourceType =
  | 'main_frame'
  | 'sub_frame'
  | 'stylesheet'
  | 'script'
  | 'image'
  | 'font'
  | 'object'
  | 'xmlhttprequest'
  | 'ping'
  | 'csp_report'
  | 'media'
  | 'websocket'
  | 'webtransport'
  | 'webbundle'
  | 'other';

export interface RuleCondition {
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
  [k: string]: unknown;
}

export interface Rule {
  id: number;
  priority?: number;
  action: { type: string; [k: string]: unknown };
  condition: RuleCondition;
}

export interface MatchRequest {
  url: string;
  type: ResourceType;
  /** Host of the document that made the request, if any. */
  initiatorHost?: string;
  method?: string;
}

const TYPES = new Set<string>([
  'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest',
  'ping', 'csp_report', 'media', 'websocket', 'webtransport', 'webbundle', 'other',
]);

/** Maps a `webRequest` resource type (Chromium or Firefox) to its DNR type. */
export function toResourceType(type: string): ResourceType {
  if (TYPES.has(type)) return type as ResourceType;
  switch (type) {
    case 'imageset':
      return 'image';
    case 'beacon':
      return 'ping';
    case 'object_subrequest':
      return 'object';
    default:
      return 'other';
  }
}

/** True when `host` is `domain` or one of its subdomains. */
export function hostMatches(host: string, domain: string): boolean {
  return host === domain || (host.endsWith(domain) && host.charCodeAt(host.length - domain.length - 1) === 46);
}

const anyDomain = (host: string | undefined, domains: string[] | undefined) =>
  host !== undefined && domains !== undefined && domains.some((d) => hostMatches(host, d));

/** Second-level labels under which registrable domains take three labels (`example.co.uk`). */
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'or', 'ne', 'go', 'gv', 'in', 'kiev', 'kharkov']);

type DomainLookup = (host: string, sharedHosting: boolean) => string | null;
let registrableDomain: DomainLookup | null = null;

/** Makes `siteOf` and `domainOf` exact (called by `usePublicSuffixes`). */
export function useRegistrableDomains(lookup: DomainLookup): void {
  registrableDomain = lookup;
}

/**
 * Registrable domain ("eTLD+1") of a host; the host itself when it has none
 * (an address, a public suffix). Customers of shared hosting (`github.io`)
 * are separate sites. Exact once `usePublicSuffixes()` has run; otherwise an
 * approximation without the Public Suffix List.
 */
export const siteOf = (host: string): string => registrable(host, true);

/** As `siteOf`, but shared hosting counts as its owner's (`x.googleapis.com` → `googleapis.com`). */
export const domainOf = (host: string): string => registrable(host, false);

function registrable(host: string, sharedHosting: boolean): string {
  if (/^[\d.]+$/.test(host) || host.includes(':')) return host;
  if (registrableDomain) return registrableDomain(host, sharedHosting) ?? host;
  const labels = host.split('.');
  if (labels.length <= 2) return host;
  const tld = labels[labels.length - 1]!;
  const sld = labels[labels.length - 2]!;
  const take = tld.length === 2 && SECOND_LEVEL.has(sld) ? 3 : 2;
  return labels.slice(-take).join('.');
}

const SEPARATOR = '(?:[^\\w\\-.%]|$)';
const patternCache = new Map<string, RegExp | null>();

/** Compiles a DNR `urlFilter` into a regular expression. */
export function urlFilterToRegExp(filter: string, caseSensitive = false): RegExp {
  let src = '';
  let rest = filter;
  if (rest.startsWith('||')) {
    src = '^[a-z][a-z0-9+.-]*:\\/\\/(?:[^/?#]*\\.)?';
    rest = rest.slice(2);
  } else if (rest.startsWith('|')) {
    src = '^';
    rest = rest.slice(1);
  }
  let end = '';
  if (rest.endsWith('|')) {
    end = '$';
    rest = rest.slice(0, -1);
  }
  for (const ch of rest) {
    if (ch === '*') src += '.*';
    else if (ch === '^') src += SEPARATOR;
    else src += ch.replace(/[.+?${}()|[\]\\/]/g, '\\$&');
  }
  return new RegExp(src + end, caseSensitive ? '' : 'i');
}

function compiled(kind: 'u' | 'r', pattern: string, caseSensitive: boolean): RegExp | null {
  const key = `${kind}${caseSensitive ? 'C' : 'c'}${pattern}`;
  let re = patternCache.get(key);
  if (re === undefined) {
    try {
      re = kind === 'u' ? urlFilterToRegExp(pattern, caseSensitive) : new RegExp(pattern, caseSensitive ? '' : 'i');
    } catch {
      re = null;
    }
    if (patternCache.size > 5000) patternCache.clear();
    patternCache.set(key, re);
  }
  return re;
}

/**
 * The domain in `condition.requestDomains` that `host` matched, for rules
 * merged from many `||host^` filters.
 */
export function matchedRequestDomain(condition: RuleCondition, host: string): string | undefined {
  return condition.requestDomains?.filter((d) => hostMatches(host, d)).sort((a, b) => b.length - a.length)[0];
}

/** Whether a rule's condition matches the request. */
export function matchesCondition(c: RuleCondition, req: MatchRequest): boolean {
  let url: URL;
  try {
    url = new URL(req.url);
  } catch {
    return false;
  }
  // IPv6 keeps its brackets: Chromium matches domain conditions against `[::1]`.
  const host = url.hostname.replace(/\.$/, '');

  // Resource types: with neither list, every type but main_frame matches.
  if (c.resourceTypes) {
    if (!c.resourceTypes.includes(req.type)) return false;
  } else if (c.excludedResourceTypes) {
    if (c.excludedResourceTypes.includes(req.type)) return false;
  } else if (req.type === 'main_frame') {
    return false;
  }

  const method = req.method?.toLowerCase();
  if (method && c.requestMethods && !c.requestMethods.includes(method)) return false;
  if (method && c.excludedRequestMethods?.includes(method)) return false;

  if (c.requestDomains && !anyDomain(host, c.requestDomains)) return false;
  if (anyDomain(host, c.excludedRequestDomains)) return false;

  if (c.initiatorDomains && !anyDomain(req.initiatorHost, c.initiatorDomains)) return false;
  if (anyDomain(req.initiatorHost, c.excludedInitiatorDomains)) return false;

  if (c.domainType) {
    // Requests without an initiator (typed navigations) are first-party.
    const first = req.initiatorHost === undefined || siteOf(req.initiatorHost) === siteOf(host);
    if (first !== (c.domainType === 'firstParty')) return false;
  }

  const caseSensitive = c.isUrlFilterCaseSensitive === true;
  if (c.urlFilter !== undefined) {
    const re = compiled('u', c.urlFilter, caseSensitive);
    if (!re?.test(req.url)) return false;
  }
  if (c.regexFilter !== undefined) {
    const re = compiled('r', c.regexFilter, caseSensitive);
    if (!re?.test(req.url)) return false;
  }
  return true;
}
