/**
 * Malicious-site warning: the pure part, shared by the list compiler, the
 * background and the warning page.
 *
 * Security lists (malware, phishing and scam hosts) compile to static rules.
 * Those without `resourceTypes` block every request to the hosts except the page
 * itself, since such a DNR rule skips `main_frame`; `$document` filters block the
 * page with the browser's bare error page. For pages, the compiler also
 * writes the lists' hosts to `threats/<rulesetId>.json`, and the background
 * turns them into dynamic rules that send a navigation to such a host to
 * Velum's `warning.html` page instead, with the address in the fragment.
 */
import type { DnrRule } from '../../scripts/lib/optimize';

export const WARNING_PAGE = '/warning.html';

/** `||host^` with nothing else: a whole host and its subdomains. */
const HOST_FILTER = /^\|\|([a-z0-9.-]+)\^$/i;
/** The host a filter names, whatever follows (`||host/path`). */
const HOST_START = /^\|\|([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?:[/^:?|]|$)/i;

const domainsOf = (condition: DnrRule['condition']) => condition.requestDomains ?? [];

/**
 * Hosts that a security ruleset blocks outright: `requestDomains` and `||host^`
 * block rules with no other condition, or for pages (`$document`, `$all`).
 * Anything narrower (a path, only some resources, a site) does not mean the
 * whole site is dangerous, nor does a list say so of a host it makes exceptions on.
 */
export function blockedHosts(rules: DnrRule[]): string[] {
  const hosts = new Set<string>();
  const excepted = new Set<string>();
  for (const { action, condition } of rules) {
    if (action.type.startsWith('allow')) {
      const named = HOST_START.exec(condition.urlFilter ?? '')?.[1];
      for (const h of [...domainsOf(condition), ...(named ? [named] : [])]) excepted.add(h.toLowerCase());
    }
    if (action.type !== 'block') continue;
    const { requestDomains, urlFilter, resourceTypes, ...narrower } = condition;
    if (Object.keys(narrower).length || (requestDomains && urlFilter)) continue;
    if (resourceTypes && !(resourceTypes as string[]).includes('main_frame')) continue;
    const named = HOST_FILTER.exec(urlFilter ?? '')?.[1];
    for (const h of [...domainsOf(condition), ...(named ? [named] : [])]) hosts.add(h.toLowerCase());
  }
  for (const h of excepted) for (let at = h; at; at = at.includes('.') ? at.slice(at.indexOf('.') + 1) : '') hosts.delete(at);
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
