/**
 * DNR ruleset optimiser.
 *
 * Most filters in tracker/host lists are plain `||example.com^` blocks. Each
 * becomes one DNR rule, but DNR can express thousands of them as a single rule
 * with `condition.requestDomains`. Merging them cuts the static-rule count
 * (which counts against Chrome's shared global quota) and the ruleset size.
 *
 * `||host^` and `requestDomains: [host]` are equivalent: both match the host
 * and its subdomains on any scheme. That holds for IPv4 addresses too, which
 * malware lists consist of.
 */

export interface DnrRule {
  id: number;
  priority?: number;
  action: { type: string; [k: string]: unknown };
  condition: { urlFilter?: string; regexFilter?: string; requestDomains?: string[]; [k: string]: unknown };
  /**
   * Source filter text, kept only at build time (written to `sources/<rulesetId>.json`,
   * never into the ruleset). In merged rules `{host}` stands for the matched domain.
   */
  source?: string;
}

/** Placeholder for the matched domain in the source of a merged rule. */
export const HOST_PLACEHOLDER = '{host}';

const HOST_ONLY = /^\|\|([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z][a-z0-9-]*)\^$/;
const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
/** A whole IPv4 address as browsers write it: numbers up to 255, without leading zeros. */
const IPV4_ONLY = new RegExp(`^\\|\\|((?:${OCTET}\\.){3}${OCTET})\\^$`);
/** Domains per merged rule. */
export const MAX_DOMAINS_PER_RULE = 10_000;

/** The host a `||host^` pattern stands for; undefined for any other pattern. */
export const hostOnly = (urlFilter: string): string | undefined => (HOST_ONLY.exec(urlFilter) ?? IPV4_ONLY.exec(urlFilter))?.[1];

export function mergeDomainRules<T extends DnrRule>(rules: T[]): DnrRule[] {
  const kept: DnrRule[] = [];
  const groups = new Map<string, { template: DnrRule; hosts: Set<string>; sources: Map<string, string> }>();

  for (const rule of rules) {
    const { urlFilter, ...rest } = rule.condition;
    const host = urlFilter ? hostOnly(urlFilter) : undefined;
    if (!host || rest.requestDomains || rest.isUrlFilterCaseSensitive) {
      kept.push(rule);
      continue;
    }
    const template: DnrRule = { id: 0, priority: rule.priority, action: rule.action, condition: rest };
    const key = JSON.stringify([template.priority, template.action, template.condition]);
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { template, hosts: new Set(), sources: new Map() }));
    group.hosts.add(host);
    if (rule.source !== undefined) group.sources.set(host, rule.source);
  }

  for (const { template, hosts, sources } of groups.values()) {
    const sorted = [...hosts].sort();
    if (sorted.length === 1) {
      const source = sources.get(sorted[0]!);
      kept.push({
        ...template,
        condition: { ...template.condition, urlFilter: `||${sorted[0]}^` },
        ...(source !== undefined ? { source } : {}),
      });
      continue;
    }
    const source = sourceTemplate(sources);
    if (source !== undefined) template.source = source;
    for (let i = 0; i < sorted.length; i += MAX_DOMAINS_PER_RULE) {
      kept.push({
        ...template,
        condition: { ...template.condition, requestDomains: sorted.slice(i, i + MAX_DOMAINS_PER_RULE) },
      });
    }
  }

  return kept.map((r, i) => ({ ...r, id: i + 1 }));
}

/**
 * Source of a merged rule: the options shared by its `||host^…` filters, with
 * `{host}` in place of the domain (`||{host}^$third-party`).
 */
function sourceTemplate(sources: Map<string, string>): string | undefined {
  for (const [host, source] of sources) {
    const exception = source.startsWith('@@') ? '@@' : '';
    const prefix = `${exception}||${host}^`;
    if (source.startsWith(prefix)) return `${exception}||${HOST_PLACEHOLDER}^${source.slice(prefix.length)}`;
  }
  return undefined;
}
