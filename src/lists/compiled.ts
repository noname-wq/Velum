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
  /** Rules that redirect to a bundled resource (`$redirect`). */
  redirectRules: number;
  /** Selectors in `cosmetic/<rulesetId>.css`. */
  genericSelectors: number;
  /** Selectors in `cosmetic/<rulesetId>.generic.json` (see `src/engine/generic.ts`). */
  lazyGenericSelectors: number;
  /** Hosts / selectors in `cosmetic/<rulesetId>.json`. */
  specificHosts: number;
  specificSelectors: number;
  /** Hosts / selectors in `cosmetic/<rulesetId>.procedural.json`. */
  proceduralHosts: number;
  proceduralSelectors: number;
  /** Sites with scriptlets, scriptlet calls, and files in `scriptlets/<rulesetId>/`. */
  scriptletHosts: number;
  scriptletCalls: number;
  scriptletFiles: number;
  /** Calls for the frames inside a site (`host>>`) in `scriptlets/<rulesetId>.frames.json`; absent when there are none. */
  frameScriptlets?: number;
  /** `$popup` rules in `popups/<rulesetId>.json` (see `src/engine/popups-core.ts`); absent before Velum had them. */
  popupRules?: number;
  /** Redirectors named by `$urlskip` filters (`src/engine/url-skip-core.ts`). */
  skipFilters?: number;
  /** HTML filters in `html/<rulesetId>.json` (Firefox only, `src/engine/html-filter.ts`). */
  htmlFilters?: number;
  /** `$replace`, `$redirect-rule` and `$cname` filters in `modifiers/<rulesetId>.json` (Firefox only). */
  modifiers?: number;
  /** Hosts in `threats/<rulesetId>.json` (security lists): pages there show a warning. */
  threatHosts?: number;
  /** Sites where this list's generic cosmetic filters are disabled. */
  genericHideHosts: string[];
  /** Sites where all of this list's cosmetic filters are disabled. */
  elemHideHosts: string[];
  /** When the source list was downloaded (ms epoch). */
  fetchedAt: number;
  /** Filters Velum cannot apply (unsupported syntax or scriptlets). */
  skipped: number;
}

export interface CompiledIndex {
  builtAt: number;
  /**
   * Hash of the generated files bundled with this build; filter updates are
   * published per build id (empty before lists are compiled).
   */
  buildId?: string;
  lists: CompiledList[];
}

export const COMPILED: CompiledIndex = generated as CompiledIndex;

export function compiledList(id: string): CompiledList | undefined {
  return COMPILED.lists.find((l) => l.id === id);
}

/** Shape of `cosmetic/<rulesetId>.json`. */
export type SpecificSelectors = Record<string, string[]>;

/**
 * Shape of `scriptlets/<rulesetId>.json`: one entry per generated MAIN-world
 * script (see `src/engine/scriptlets.ts`).
 */
export interface ScriptletRegistration {
  file: string;
  /** Exact hosts; the script is registered on them and their subdomains. */
  hosts: string[];
  /** `entity.*` hosts; the script is injected when navigating to a match. */
  entities: string[];
  /** Registered on every http/https page. */
  all?: true;
}
