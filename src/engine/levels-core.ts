/**
 * Protection-level rules, pure side: the third-party blocks of the Strict
 * (fonts and frames) and Lockdown (scripts) levels, and the exceptions to them.
 *
 * - Level blocks never apply between loopback origins: a local app on
 *   `127.0.0.1` may frame `127.0.0.2` or `app.localhost`. A loopback page still
 *   gets level blocks for requests that leave the machine, and a public page
 *   for requests to loopback addresses.
 * - The user can lift level blocks for a request host (and its subdomains)
 *   everywhere (`GlobalSettings.levelAllow`) or on one site
 *   (`SiteSettings.levelAllow`, inherited by its subdomains), without lowering
 *   the level. Exceptions lift only the level block: list rules still apply.
 * - Hosts of checks that stand in front of whole sites (`CHECK_DOMAINS`) are
 *   such an exception for everyone.
 *
 * Exceptions are `excludedRequestDomains` on the block rules, so per level
 * there is a default rule, a rule for loopback pages and one rule per site
 * that has exceptions of its own. Ids:
 *   2, 3       default Strict / Lockdown rules
 *   5, 6       Strict / Lockdown rules for loopback pages
 *   100..549   Strict rules of sites with their own exceptions
 *   550..999   Lockdown rules of sites with their own exceptions
 */
import type { HostScope } from '../storage/settings';
import { isHostname } from '../storage/hostname';

export const STRICT_RULE_ID = 2;
export const LOCKDOWN_RULE_ID = 3;
export const STRICT_LOOPBACK_RULE_ID = 5;
export const LOCKDOWN_LOOPBACK_RULE_ID = 6;
const STRICT_SITE_BASE = 100;
const LOCKDOWN_SITE_BASE = 550;
const SITE_RULES_END = 1000;
/** Most sites with exceptions of their own that get rules (per level). */
export const MAX_LEVEL_EXCEPTION_SITES = LOCKDOWN_SITE_BASE - STRICT_SITE_BASE;
/** Most hosts allowed on one site, or everywhere. */
export const MAX_LEVEL_ALLOW = 500;

/**
 * Above every static rule: the list compiler gives `$important` filters
 * priorities just over 1,000,000. A pause or an exception the user asked for
 * must win over them too.
 */
export const USER_PRIORITY = 10_000_000;

export type Level = 'strict' | 'lockdown';

/** The level whose block a dynamic rule id is, if any. */
export function levelOfRule(ruleId: number): Level | null {
  if (ruleId === STRICT_RULE_ID || ruleId === STRICT_LOOPBACK_RULE_ID) return 'strict';
  if (ruleId === LOCKDOWN_RULE_ID || ruleId === LOCKDOWN_LOOPBACK_RULE_ID) return 'lockdown';
  if (ruleId >= STRICT_SITE_BASE && ruleId < LOCKDOWN_SITE_BASE) return 'strict';
  if (ruleId >= LOCKDOWN_SITE_BASE && ruleId < SITE_RULES_END) return 'lockdown';
  return null;
}

/** Every id level rules may use, for removal. */
export const LEVEL_RULE_IDS: readonly number[] = [
  STRICT_RULE_ID,
  LOCKDOWN_RULE_ID,
  STRICT_LOOPBACK_RULE_ID,
  LOCKDOWN_LOOPBACK_RULE_ID,
  ...Array.from({ length: SITE_RULES_END - STRICT_SITE_BASE }, (_, i) => STRICT_SITE_BASE + i),
];

/**
 * Loopback hosts as DNR domains. `localhost` covers its subdomains. Domain
 * conditions match by suffix, so of `127.0.0.0/8` the addresses local apps
 * use, `127.0.0.1` to `127.0.0.255`, are listed one by one.
 */
export const LOOPBACK_DOMAINS: readonly string[] = [
  'localhost',
  '[::1]',
  ...Array.from({ length: 255 }, (_, i) => `127.0.0.${i + 1}`),
];

/**
 * Cloudflare's check (“Just a moment…”, Turnstile) runs in a third-party frame
 * and script. Blocked, it can never be passed, and the site behind it never
 * opens. Only checks that guard whole sites belong here: captchas on single
 * forms (reCAPTCHA, hCaptcha) are left to the user's exceptions.
 */
export const CHECK_DOMAINS: readonly string[] = ['challenges.cloudflare.com'];

const IPV4_LOOPBACK = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;

/** Whether a hostname is a loopback address or name. */
export function isLoopback(host: string): boolean {
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || IPV4_LOOPBACK.test(host);
}

/** Whether `host` is `domain` or one of its subdomains. */
export const coveredBy = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/** Where the Strict and Lockdown levels apply (see `profileScope`). */
export interface LevelScopes {
  strict: HostScope;
  lockdown: HostScope;
}

/** Request hosts whose level blocks are lifted: everywhere, and per site. */
export interface LevelExceptions {
  everywhere: string[];
  /** site → request hosts; a site's subdomains inherit its exceptions. */
  sites: Record<string, string[]>;
}

export const NO_LEVEL_EXCEPTIONS: LevelExceptions = { everywhere: [], sites: {} };

type Rule = Browser.declarativeNetRequest.Rule;
type ResourceType = `${Browser.declarativeNetRequest.ResourceType}`;

/**
 * Stored hostnames as DNR domains, sorted. They are taken as `URL.hostname`
 * gives them: DNR (and Velum's Firefox engine) match IPv6 hosts with their
 * brackets (`[::1]`).
 */
const sorted = (hosts: Iterable<string>) => [...new Set(hosts)].sort();

/** Whether a page on `host` is in `scope` (hosts cover their subdomains). */
const inScope = (host: string, scope: HostScope) => scope.hosts.some((h) => coveredBy(host, h)) !== scope.all;

function levelRulesFor(
  scope: HostScope,
  types: ResourceType[],
  ids: { main: number; loopback: number; sites: number },
  exceptions: LevelExceptions,
): Rule[] {
  if (!scope.all && !scope.hosts.length) return [];
  const block = (id: number, condition: Record<string, unknown>): Rule =>
    ({
      id,
      priority: USER_PRIORITY - 1,
      action: { type: 'block' },
      condition: Object.fromEntries(
        Object.entries({ domainType: 'thirdParty', resourceTypes: types, ...condition }).filter(
          ([, v]) => !Array.isArray(v) || v.length,
        ),
      ),
    }) as Rule;

  // Sites with exceptions of their own, where the level applies, get a rule each.
  const own = Object.entries(exceptions.sites)
    .filter(([site, hosts]) => hosts.length && inScope(site, scope))
    .map(([site]) => site)
    .sort()
    .slice(0, MAX_LEVEL_EXCEPTION_SITES);
  const everywhere = [...CHECK_DOMAINS, ...exceptions.everywhere];
  // Sites the scope leaves out (`all`), and the sites with their own rule, are not the default rule's.
  const left = scope.all ? scope.hosts : [];
  const rules: Rule[] = [];

  const included = scope.all ? [] : scope.hosts.filter((h) => !own.includes(h) && !isLoopback(h));
  if (scope.all || included.length) {
    rules.push(
      block(ids.main, {
        ...(scope.all ? {} : { initiatorDomains: sorted(included) }),
        excludedInitiatorDomains: scope.all
          ? sorted([...left, ...own, ...LOOPBACK_DOMAINS])
          : sorted(own.filter((o) => included.some((h) => coveredBy(o, h)))),
        excludedRequestDomains: sorted(everywhere),
      }),
    );
  }

  const loopbackPages = scope.all ? [...LOOPBACK_DOMAINS] : scope.hosts.filter((h) => !own.includes(h) && isLoopback(h));
  if (loopbackPages.length) {
    rules.push(
      block(ids.loopback, {
        initiatorDomains: sorted(loopbackPages),
        excludedInitiatorDomains: sorted([...left, ...own].filter((h) => loopbackPages.some((p) => coveredBy(h, p)))),
        excludedRequestDomains: sorted([...everywhere, ...LOOPBACK_DOMAINS]),
      }),
    );
  }

  own.forEach((site, i) => {
    const inherited = own.filter((s) => coveredBy(site, s)).flatMap((s) => exceptions.sites[s] ?? []);
    rules.push(
      block(ids.sites + i, {
        initiatorDomains: [site],
        // Subdomains with a scope or a rule of their own.
        excludedInitiatorDomains: sorted([...left, ...own].filter((h) => h !== site && coveredBy(h, site))),
        excludedRequestDomains: sorted([...everywhere, ...inherited, ...(isLoopback(site) ? LOOPBACK_DOMAINS : [])]),
      }),
    );
  });
  return rules;
}

/**
 * Protection-level rules. They block below `USER_PRIORITY`, so exceptions
 * made with “Fix this site” still win, and above every list rule, so a list's
 * own exceptions do not undo a level the user chose.
 */
export function levelRules(scopes: LevelScopes, exceptions: LevelExceptions = NO_LEVEL_EXCEPTIONS): Rule[] {
  return [
    ...levelRulesFor(scopes.strict, ['font', 'sub_frame'], { main: STRICT_RULE_ID, loopback: STRICT_LOOPBACK_RULE_ID, sites: STRICT_SITE_BASE }, exceptions),
    ...levelRulesFor(
      scopes.lockdown,
      ['script'],
      { main: LOCKDOWN_RULE_ID, loopback: LOCKDOWN_LOOPBACK_RULE_ID, sites: LOCKDOWN_SITE_BASE },
      exceptions,
    ),
  ];
}

/** A request host the protection level blocked on a page. */
export interface LevelBlock {
  host: string;
  level: Level;
  count: number;
}

/** Hosts the Strict and Lockdown levels blocked, from a page's request log, most requests first. */
export function levelBlocks(entries: readonly { url: string; outcome: string; rule?: { rulesetId: string; ruleId: number } }[]): LevelBlock[] {
  const out = new Map<string, LevelBlock>();
  for (const e of entries) {
    if (e.outcome !== 'blocked' || e.rule?.rulesetId !== '_dynamic') continue;
    const level = levelOfRule(e.rule.ruleId);
    if (!level) continue;
    let host: string;
    try {
      host = new URL(e.url).hostname;
    } catch {
      continue;
    }
    const seen = out.get(host);
    if (seen) {
      seen.count++;
      if (level === 'lockdown') seen.level = 'lockdown';
    } else out.set(host, { host, level, count: 1 });
  }
  return [...out.values()].sort((a, b) => b.count - a.count || a.host.localeCompare(b.host));
}

/** The request host typed for a level exception (`cdn.example`, an address, `127.0.0.2:8080`), or null. */
export function levelHost(input: string): string | null {
  const text = input.trim().toLowerCase();
  if (!text) return null;
  try {
    const host = new URL(text.includes('://') ? text : `https://${text}`).hostname;
    return isHostname(host) && !host.endsWith('.') ? host : null;
  } catch {
    return null;
  }
}
