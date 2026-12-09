/**
 * Adapts compiled DNR rulesets to Firefox, which rejects rules that use
 * Chromium-only features (and logs a warning for each one).
 *
 * - Resource types Firefox does not know (`webtransport`, `webbundle`) are
 *   removed from `resourceTypes` / `excludedResourceTypes`. A rule whose
 *   `resourceTypes` only listed those types is dropped.
 * - Rules with a `responseHeaders` condition are dropped: without that
 *   condition they would block more than the filter intends.
 *
 * Rule ids are kept, so the request log's source maps stay valid.
 */
import type { DnrRule } from './optimize';

const UNSUPPORTED_TYPES = new Set(['webtransport', 'webbundle']);
const UNSUPPORTED_CONDITIONS = ['responseHeaders', 'excludedResponseHeaders'];

export function adaptRulesForFirefox<T extends DnrRule>(rules: T[]): { rules: T[]; dropped: number } {
  const out: T[] = [];
  for (const rule of rules) {
    const c = rule.condition as DnrRule['condition'] & { resourceTypes?: string[]; excludedResourceTypes?: string[] };
    if (UNSUPPORTED_CONDITIONS.some((k) => k in c)) continue;
    const condition = { ...c };
    if (c.resourceTypes) {
      const types = c.resourceTypes.filter((t) => !UNSUPPORTED_TYPES.has(t));
      if (!types.length) continue;
      condition.resourceTypes = types;
    }
    if (c.excludedResourceTypes) {
      const types = c.excludedResourceTypes.filter((t) => !UNSUPPORTED_TYPES.has(t));
      if (types.length) condition.excludedResourceTypes = types;
      else delete condition.excludedResourceTypes;
    }
    out.push({ ...rule, condition });
  }
  return { rules: out, dropped: rules.length - out.length };
}
