/**
 * Shape of `src/lists/generated/index.json`, written by `scripts/build-lists.ts`
 * and shipped inside the extension.
 */
import generated from './generated/index.json';

export interface CompiledList {
  id: string;
  rulesetId: string;
  /** Network filters in the source list. */
  networkFilters: number;
  /** Static DNR rules in `rulesets/<rulesetId>.json`. */
  networkRules: number;
  regexRules: number;
  /** Selectors in `cosmetic/<rulesetId>.css`. */
  genericSelectors: number;
  /** Hosts / selectors in `cosmetic/<rulesetId>.json`. */
  specificHosts: number;
  specificSelectors: number;
  /** Sites where this list's generic cosmetic filters are disabled. */
  genericHideHosts: string[];
  /** Sites where all of this list's cosmetic filters are disabled. */
  elemHideHosts: string[];
  /** When the source list was downloaded (ms epoch). */
  fetchedAt: number;
  /** Filters the converter could not express in DNR. */
  skipped: number;
}

export interface CompiledIndex {
  builtAt: number;
  lists: CompiledList[];
}

export const COMPILED: CompiledIndex = generated as CompiledIndex;

export function compiledList(id: string): CompiledList | undefined {
  return COMPILED.lists.find((l) => l.id === id);
}

/** Shape of `cosmetic/<rulesetId>.json`. */
export type SpecificSelectors = Record<string, string[]>;
