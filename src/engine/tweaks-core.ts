/**
 * Site tweaks, pure side: compiling the filter tweaks of the catalogue
 * (`src/lists/tweaks.ts`, at build time) and turning the ones that are on into
 * sources of the user's-filters view, so they are injected, scoped, reported
 * in page activity and tested by “Fix this site” exactly like “My filters”.
 */
import { activeTweaks, TWEAKS, tweakRulesetId, type Tweak } from '../lists/tweaks';
import { compiledFrom, parseFilters, type CompiledFilters, type ParseOptions, type UserSource } from './user-filters-core';

/** Where the compiled filter tweaks are served from (`scripts/build-lists.ts`). */
export const TWEAKS_FILE = '/tweaks/index.json';

/** Tweak id → compiled filters. */
export type CompiledTweaks = Record<string, CompiledFilters>;

/**
 * Compiles every filter tweak. Tweaks are Velum's own and may use any
 * scriptlet; they must not have network filters (they would need dynamic
 * rules) or any filter Velum cannot apply as written: each is a `problem`,
 * and the build fails on them.
 */
export function compileTweaks(
  options: Omit<ParseOptions, 'trusted'>,
  tweaks: readonly Tweak[] = TWEAKS,
): { data: CompiledTweaks; problems: string[] } {
  const data: CompiledTweaks = {};
  const problems: string[] = [];
  for (const t of tweaks) {
    if (!t.filters) continue;
    const parsed = parseFilters(t.filters, { ...options, trusted: true });
    for (const l of [...parsed.networkLines, ...parsed.popupLines]) problems.push(`${t.id}: network filters are not supported in tweaks: ${l.source}`);
    const compiled = compiledFrom({ ...parsed, networkLines: [], popupLines: [] }, { rules: [], errors: [] }, 0);
    for (const p of compiled.problems) problems.push(`${t.id}: ${p.filter}: ${p.message}`);
    data[t.id] = compiled;
  }
  return { data, problems };
}

/** The compiled filter tweaks that are on, as sources of the user's-filters view. */
export function tweakSources(enabledTweaks: readonly string[], compiled: CompiledTweaks): UserSource[] {
  return activeTweaks(enabledTweaks).flatMap((t) =>
    compiled[t.id] ? [{ rulesetId: tweakRulesetId(t.id), data: compiled[t.id]! }] : [],
  );
}
