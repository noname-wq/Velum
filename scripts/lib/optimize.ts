/**
 * DNR ruleset optimiser.
 *
 * Most filters in tracker/host lists are plain `||example.com^` blocks. Each
 * becomes one DNR rule, but DNR can express thousands of them as a single rule
 * with `condition.requestDomains`. Merging them cuts the static-rule count
 * (which counts against Chrome's shared global quota) and the ruleset size.
 *
 * `||host^` and `requestDomains: [host]` are equivalent: both match the host
 * and its subdomains on any scheme.
 */

export interface DnrRule {
  id: number;
  priority?: number;
  action: { type: string; [k: string]: unknown };
  condition: { urlFilter?: string; regexFilter?: string; requestDomains?: string[]; [k: string]: unknown };
}

const HOST_ONLY = /^\|\|([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z][a-z0-9-]*)\^$/;
const MAX_DOMAINS_PER_RULE = 10_000;

export function mergeDomainRules<T extends DnrRule>(rules: T[]): DnrRule[] {
  const kept: DnrRule[] = [];
  const groups = new Map<string, { template: DnrRule; hosts: Set<string> }>();

  for (const rule of rules) {
    const { urlFilter, ...rest } = rule.condition;
    const m = urlFilter ? HOST_ONLY.exec(urlFilter) : null;
    if (!m?.[1] || rest.requestDomains || rest.isUrlFilterCaseSensitive) {
      kept.push(rule);
      continue;
    }
    const template: DnrRule = { id: 0, priority: rule.priority, action: rule.action, condition: rest };
    const key = JSON.stringify([template.priority, template.action, template.condition]);
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { template, hosts: new Set() }));
    group.hosts.add(m[1]);
  }

  for (const { template, hosts } of groups.values()) {
    const sorted = [...hosts].sort();
    if (sorted.length === 1) {
      kept.push({ ...template, condition: { ...template.condition, urlFilter: `||${sorted[0]}^` } });
      continue;
    }
    for (let i = 0; i < sorted.length; i += MAX_DOMAINS_PER_RULE) {
      kept.push({
        ...template,
        condition: { ...template.condition, requestDomains: sorted.slice(i, i + MAX_DOMAINS_PER_RULE) },
      });
    }
  }

  return kept.map((r, i) => ({ ...r, id: i + 1 }));
}
