/**
 * Adapts compiled rulesets to Firefox, where Velum's blocking `webRequest`
 * engine (`src/engine/webrequest.ts`) applies them.
 *
 * - Resource types Firefox does not know (`webtransport`, `webbundle`) are
 *   removed from `resourceTypes` / `excludedResourceTypes`. A rule whose
 *   `resourceTypes` only listed those types is dropped: it could never match.
 * - Rules with a response-header condition are kept: the engine checks them
 *   when the response headers arrive.
 *
 * Rule ids are kept, so the request log's source maps stay valid.
 */
import type { DnrRule } from './optimize';

const UNSUPPORTED_TYPES = new Set(['webtransport', 'webbundle']);

export function adaptRulesForFirefox<T extends DnrRule>(rules: T[]): { rules: T[]; dropped: number } {
  const out: T[] = [];
  for (const rule of rules) {
    const c = rule.condition as DnrRule['condition'] & { resourceTypes?: string[]; excludedResourceTypes?: string[] };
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
