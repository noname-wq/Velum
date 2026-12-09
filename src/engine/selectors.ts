/**
 * Which hiding selectors Velum can apply: shared by the list compiler (which
 * parses CSS with css-tree) and the runtime parser of the user's own filters
 * (which asks the page's DOM). Both pass in `parses`, a check that a plain
 * selector list is valid CSS.
 */
import { nativeFragments, parseProcedural, splitSelectorList } from './procedural';

/** Procedural / extended pseudo-classes that are not native CSS. */
export const EXTENDED_SYNTAX =
  /:(?:has-text|-abp-[\w-]+|upward|xpath|matches-css(?:-before|-after)?|matches-attr|matches-path|matches-prop|matches-media|min-text-length|watch-attr|remove|remove-attr|remove-class|style|others|contains|if|if-not|nth-ancestor|shadow-dom)\(|:-abp-|\[-ext-/;

/**
 * Pseudo-classes/elements Chromium and Firefox both support. Anything else
 * would invalidate the whole CSS rule it is grouped in, so it is dropped.
 */
const SUPPORTED_PSEUDOS = new Set([
  'not', 'is', 'where', 'has', 'nth-child', 'nth-last-child', 'nth-of-type', 'nth-last-of-type',
  'first-child', 'last-child', 'only-child', 'first-of-type', 'last-of-type', 'only-of-type',
  'empty', 'root', 'scope', 'link', 'any-link', 'visited', 'hover', 'active', 'focus',
  'focus-within', 'focus-visible', 'target', 'lang', 'checked', 'disabled', 'enabled',
  'required', 'optional', 'read-only', 'read-write', 'placeholder-shown', 'default',
  'indeterminate', 'valid', 'invalid', 'in-range', 'out-of-range', 'defined',
  'before', 'after', 'first-line', 'first-letter',
]);

export function pseudosSupported(selector: string): boolean {
  // Ignore quoted strings and attribute selectors, where ':' is literal.
  const bare = selector.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '').replace(/\[[^\]]*\]/g, '');
  for (const m of bare.matchAll(/::?([a-zA-Z-]+)/g)) {
    if (!SUPPORTED_PSEUDOS.has(m[1]!.toLowerCase())) return false;
  }
  return true;
}

export interface SelectorChecks {
  /** A plain CSS selector both browsers support. */
  isValidSelector(selector: string): boolean;
  /** A site-specific procedural selector this engine can run, with valid CSS parts. */
  isSupportedProcedural(selector: string): boolean;
}

export function selectorChecks(parses: (selector: string) => boolean): SelectorChecks {
  const isValidSelector = (selector: string) =>
    !EXTENDED_SYNTAX.test(selector) && pseudosSupported(selector) && parses(selector);
  const isSupportedProcedural = (selector: string) =>
    splitSelectorList(selector).every((part) => {
      const parsed = parseProcedural(part);
      if (parsed === null) return false;
      if (parsed === false) return isValidSelector(part);
      return nativeFragments(parsed).every((css) => isValidSelector(css));
    });
  return { isValidSelector, isSupportedProcedural };
}
