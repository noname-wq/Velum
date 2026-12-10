/**
 * Malicious-site warning: the pure part, shared by the list compiler, the
 * background and the warning page.
 *
 * Security lists (malware and phishing hosts) compile to static rules that
 * block every request to those hosts except the page itself: a DNR rule
 * without `resourceTypes` skips `main_frame`. For pages, the compiler also
 * writes the lists' hosts to `threats/<rulesetId>.json`, and the background
 * turns them into dynamic rules that send a navigation to such a host to
 * Velum's `warning.html` page instead, with the address in the fragment.
 */
import type { DnrRule } from '../../scripts/lib/optimize';

export const WARNING_PAGE = '/warning.html';

/** `||host^` with nothing else: a whole host and its subdomains. */
const HOST_FILTER = /^\|\|([a-z0-9.-]+)\^$/i;

/**
 * Hosts that a security ruleset blocks outright: plain `requestDomains` and
 * `||host^` block rules with no other condition. Anything narrower (a path, a
 * resource type, a site) does not mean the whole site is dangerous.
 */
export function blockedHosts(rules: DnrRule[]): string[] {
  const hosts = new Set<string>();
  for (const { action, condition } of rules) {
    if (action.type !== 'block') continue;
    const keys = Object.keys(condition);
    if (keys.length === 1 && Array.isArray(condition.requestDomains))
      for (const h of condition.requestDomains as string[]) hosts.add(h.toLowerCase());
    else if (keys.length === 1 && typeof condition.urlFilter === 'string') {
      const m = HOST_FILTER.exec(condition.urlFilter);
      if (m) hosts.add(m[1]!.toLowerCase());
    }
  }
  return [...hosts].sort();
}

/** Whether `hostname` is one of `hosts` or a subdomain of one (as `requestDomains` matches). */
export function matchesHost(hostname: string, hosts: ReadonlySet<string>): string | null {
  let h = hostname.toLowerCase();
  for (;;) {
    if (hosts.has(h)) return h;
    const dot = h.indexOf('.');
    if (dot < 0) return null;
    h = h.slice(dot + 1);
  }
}

/** Messages from the warning page to the background. */
export type ThreatMessage =
  | { type: 'threat:lookup'; url: string }
  | { type: 'threat:proceed'; url: string };

export interface ThreatLookup {
  /** Names of the enabled lists that report the site. */
  lists: string[];
  /** Their ruleset ids, in the same order (for reports to the maintainers). */
  rulesets: string[];
}

export const isThreatMessage = (m: unknown): m is ThreatMessage =>
  typeof m === 'object' &&
  m !== null &&
  ((m as ThreatMessage).type === 'threat:lookup' || (m as ThreatMessage).type === 'threat:proceed') &&
  typeof (m as ThreatMessage).url === 'string';

/** The http(s) hostname of a URL, or null. */
export function httpHostname(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname || null : null;
  } catch {
    return null;
  }
}
