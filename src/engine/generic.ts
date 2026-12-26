/**
 * Lazy generic element hiding: the model shared by the list compiler and the
 * background.
 *
 * Most generic selectors start with a class or an id (`.ad-banner`,
 * `#sponsor > img`) and cannot match a page that has no element with that
 * class or id. The compiler files such selectors under that token (the key);
 * the content script `generic.js` reports the classes and ids a page actually
 * uses, and the background injects only the selectors filed under them.
 *
 * This also lets per-site exceptions (`example.com#@#.ad`) lift a generic
 * selector on one site while it still applies everywhere else. Generic
 * selectors without a key that are lifted on some site are filed under
 * `ANY_KEY` and injected into every page that is not excepted.
 *
 * Generic selectors with no key and no exception stay in the static
 * `cosmetic/<rulesetId>.css`, which the browser applies without any script.
 */
import { splitSelectorList } from './procedural';

/** Key for selectors that apply to every page (no class or id to wait for). */
export const ANY_KEY = '*';

/** Shape of `cosmetic/<rulesetId>.generic.json`. */
export interface LazyGeneric {
  /** `.class`, `#id` or `ANY_KEY` → selectors. */
  keyed: Record<string, string[]>;
  /** host (or `entity.*`) → generic selectors lifted on that site and its subdomains. */
  except: Record<string, string[]>;
}

const KEY_RE = /^([.#])(-?[A-Za-z_][\w-]*)(?![\w\\-])/;

/**
 * The class or id (`.name` / `#name`) a page must contain for `selector` to
 * match, or null when the selector does not start with one. Selector lists
 * and escaped names get no key.
 */
export function genericKey(selector: string): string | null {
  const s = selector.trim();
  if (splitSelectorList(s).length > 1) return null;
  const m = KEY_RE.exec(s);
  return m ? `${m[1]}${m[2]}` : null;
}

/**
 * Selectors filed under `keys` that are not lifted on any of the site's host
 * candidates (see `hostCandidates` in `host-patterns.ts`).
 */
export function lazySelectors(data: LazyGeneric, keys: Iterable<string>, candidates: string[]): string[] {
  const lifted = new Set<string>();
  for (const c of candidates) for (const sel of data.except[c] ?? []) lifted.add(sel);
  const out = new Set<string>();
  for (const key of keys) {
    for (const sel of data.keyed[key] ?? []) if (!lifted.has(sel)) out.add(sel);
  }
  return [...out];
}
