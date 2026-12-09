/**
 * Splits a preprocessed filter list into network filters (fed to the DNR
 * converter), cosmetic filters (compiled to CSS or kept as procedural
 * selectors) and scriptlet filters, and extracts per-site exceptions
 * (`$generichide`, `$elemhide`, `$document`, `$jsinject`).
 */
import { parse as parseCss } from 'css-tree';
import { nativeFragments, parseProcedural, splitSelectorList } from '../../src/engine/procedural';
import { collectScriptlet, emptyScriptletSet, type ScriptletSet } from './scriptlets';
import { ANY_KEY, genericKey } from '../../src/engine/generic';

export interface CosmeticResult {
  /**
   * Generic selectors applied by static CSS: those with no class or id key
   * (see `src/engine/generic.ts`) and no per-site exception.
   */
  generic: string[];
  /** Generic selectors applied lazily: key (`.class`, `#id`, `*`) → selectors. */
  lazyGeneric: Map<string, Set<string>>;
  /** host (or `entity.*`) → generic selectors lifted on that site. */
  genericExceptions: Map<string, Set<string>>;
  /** host (or `entity.*`) → selectors. */
  specific: Map<string, Set<string>>;
  /** Sites where generic cosmetic filters must not apply. */
  genericHideHosts: Set<string>;
  /** Sites where no cosmetic filters apply at all. */
  elemHideHosts: Set<string>;
  /** host (or `entity.*`) → procedural selectors (see `src/engine/procedural.ts`). */
  procedural: Map<string, Set<string>>;
  skipped: { procedural: number; script: number; invalid: number; negatedOnly: number };
}

export interface SplitResult {
  network: string[];
  cosmetic: CosmeticResult;
  scriptlets: ScriptletSet;
  /** Sites where scriptlets must not run (`$document`, `$elemhide`, `$specifichide`, `$jsinject`). */
  noScriptletHosts: Set<string>;
}

export interface SplitOptions {
  /** The list may use `trusted-*` scriptlets. */
  trusted?: boolean;
  /**
   * Apply every generic selector lazily, none through static CSS. Cookie-notice
   * lists need this: their hiding waits for cookie auto-reject in each frame.
   */
  allLazy?: boolean;
}

/** Procedural / extended pseudo-classes that are not native CSS. */
const EXTENDED_SYNTAX =
  /:(?:has-text|-abp-[\w-]+|upward|xpath|matches-css(?:-before|-after)?|matches-attr|matches-path|matches-prop|matches-media|min-text-length|watch-attr|remove|remove-attr|remove-class|style|others|contains|if|if-not|nth-ancestor|shadow-dom)\(|:-abp-|\[-ext-/;

const COSMETIC_RE = /^([^\s/|$#]*)(#@?#|#@?\?#|#@?\$\??#|#@?%#)(.*)$/;
const HOSTS_RE = /^(?:0\.0\.0\.0|127\.0\.0\.1|::1?)\s+([\w.-]+)\s*(?:#.*)?$/;
const PLAIN_HOST_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
const SITE_EXCEPTION_RE = /^@@\|\|([\w.-]+)\^?\$(.+)$/;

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

function pseudosSupported(selector: string): boolean {
  // Ignore quoted strings and attribute selectors, where ':' is literal.
  const bare = selector.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '').replace(/\[[^\]]*\]/g, '');
  for (const m of bare.matchAll(/::?([a-zA-Z-]+)/g)) {
    if (!SUPPORTED_PSEUDOS.has(m[1]!.toLowerCase())) return false;
  }
  return true;
}

export function isValidSelector(selector: string): boolean {
  if (EXTENDED_SYNTAX.test(selector) || !pseudosSupported(selector)) return false;
  try {
    let ok = true;
    parseCss(selector, {
      context: 'selectorList',
      onParseError: () => {
        ok = false;
      },
    });
    return ok;
  } catch {
    return false;
  }
}

/** A site-specific procedural selector this engine can run, with valid CSS parts. */
export function isSupportedProcedural(selector: string): boolean {
  const parts = splitSelectorList(selector);
  return parts.every((part) => {
    const parsed = parseProcedural(part);
    if (parsed === null) return false;
    if (parsed === false) return isValidSelector(part);
    return nativeFragments(parsed).every((css) => isValidSelector(css));
  });
}

function addSpecific(map: Map<string, Set<string>>, host: string, selector: string) {
  let set = map.get(host);
  if (!set) map.set(host, (set = new Set()));
  set.add(selector);
}

export function splitList(text: string, options: SplitOptions = {}): SplitResult {
  const network: string[] = [];
  const generic = new Set<string>();
  const specific = new Map<string, Set<string>>();
  const procedural = new Map<string, Set<string>>();
  const genericExceptions = new Set<string>();
  const specificExceptions: [string, string][] = [];
  const genericHideHosts = new Set<string>();
  const elemHideHosts = new Set<string>();
  const noScriptletHosts = new Set<string>();
  const scriptlets = emptyScriptletSet();
  const skipped = { procedural: 0, script: 0, invalid: 0, negatedOnly: 0 };

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('!') || line.startsWith('[')) continue;
    // `#` starts a hosts-file comment, but `##` / `#@#` / `#?#` are generic cosmetic filters.
    if (line.startsWith('#') && !/^#@?[#?$%]/.test(line)) continue;

    const c = COSMETIC_RE.exec(line);
    if (c) {
      const [, domainsPart = '', rawSep = '', body = ''] = c;
      if (collectScriptlet(scriptlets, domainsPart, rawSep, body, options.trusted ?? false)) continue;
      if (rawSep.includes('%')) {
        skipped.script++; // raw JavaScript (`#%#`) is never run
        continue;
      }
      if (rawSep.includes('$')) {
        skipped.procedural++; // `#$#` CSS injection
        continue;
      }
      // `#?#` (extended CSS) has the same meaning as `##` here.
      const sep = rawSep.replace('?', '');
      const domains = domainsPart ? domainsPart.split(',').map((d) => d.trim()).filter(Boolean) : [];
      const positives = domains.filter((d) => !d.startsWith('~'));
      const negated = domains.length > 0 && positives.length === 0;

      if (sep === '#@#') {
        if (positives.length === 0) genericExceptions.add(body);
        else for (const host of positives) specificExceptions.push([host, body]);
        continue;
      }
      if (body.startsWith('^')) {
        skipped.procedural++; // HTML filtering
        continue;
      }
      if (!isValidSelector(body)) {
        // Site-specific procedural selectors run in a content script.
        if (positives.length && !negated && isSupportedProcedural(body)) {
          for (const host of positives) addSpecific(procedural, host.toLowerCase(), body);
        } else if (EXTENDED_SYNTAX.test(body) || /:style\(/.test(body)) skipped.procedural++;
        else skipped.invalid++;
        continue;
      }
      if (negated) {
        // "everywhere except …" can't be expressed without a per-site unhide;
        // drop rather than risk hiding content on the excluded sites.
        skipped.negatedOnly++;
        continue;
      }
      if (positives.length === 0) generic.add(body);
      else for (const host of positives) addSpecific(specific, host.toLowerCase(), body);
      continue;
    }

    const hosts = HOSTS_RE.exec(line);
    if (hosts?.[1]) {
      if (hosts[1] !== 'localhost' && hosts[1] !== '0.0.0.0') network.push(`||${hosts[1]}^`);
      continue;
    }
    // Bare `host` and `*.host` lines (hosts-style lists) block the host and its subdomains.
    const bare = line.startsWith('*.') ? line.slice(2) : line;
    if (PLAIN_HOST_RE.test(bare)) {
      network.push(`||${bare}^`);
      continue;
    }

    const ex = SITE_EXCEPTION_RE.exec(line);
    if (ex?.[1] && ex[2]) {
      const opts = ex[2].split(',').map((o) => o.trim());
      const host = ex[1].toLowerCase();
      if (opts.some((o) => o === 'elemhide' || o === 'ehide' || o === 'document' || o === 'doc')) {
        elemHideHosts.add(host);
      } else if (opts.some((o) => o === 'generichide' || o === 'ghide')) {
        genericHideHosts.add(host);
      }
      // Scriptlets are site-specific cosmetic filtering in uBlock Origin, so
      // the exceptions that lift it (and AdGuard's `$jsinject`) disable them.
      const noScriptlets = ['document', 'doc', 'elemhide', 'ehide', 'specifichide', 'shide', 'jsinject'];
      if (opts.some((o) => noScriptlets.includes(o))) noScriptletHosts.add(host);
      // $document exceptions are also real network allow rules; keep the line.
      if (!opts.every((o) => ['elemhide', 'ehide', 'generichide', 'ghide', 'specifichide', 'shide', 'jsinject'].includes(o))) {
        network.push(line);
      }
      continue;
    }

    network.push(line);
  }

  // A domain-less `#@#sel` lifts the selector everywhere.
  for (const sel of genericExceptions) generic.delete(sel);
  // A site exception lifts the selector there: site-specific copies are
  // dropped, generic ones are kept and lifted at runtime for that site.
  const liftedGeneric = new Map<string, Set<string>>();
  for (const [rawHost, sel] of specificExceptions) {
    const host = rawHost.toLowerCase();
    specific.get(host)?.delete(sel);
    procedural.get(host)?.delete(sel);
    if (generic.has(sel)) addSpecific(liftedGeneric, host, sel);
  }
  // Selectors keyed by a class or id, and any selector lifted somewhere, are
  // applied lazily; the rest stay in static CSS.
  const lifted = new Set([...liftedGeneric.values()].flatMap((set) => [...set]));
  const staticGeneric: string[] = [];
  const lazyGeneric = new Map<string, Set<string>>();
  for (const sel of generic) {
    const key = genericKey(sel) ?? (lifted.has(sel) || options.allLazy ? ANY_KEY : null);
    if (key) addSpecific(lazyGeneric, key, sel);
    else staticGeneric.push(sel);
  }
  for (const map of [specific, procedural]) {
    for (const [host, set] of map) {
      for (const sel of genericExceptions) set.delete(sel);
      if (set.size === 0) map.delete(host);
    }
  }

  return {
    network,
    cosmetic: {
      generic: staticGeneric,
      lazyGeneric,
      genericExceptions: liftedGeneric,
      specific,
      genericHideHosts,
      elemHideHosts,
      procedural,
      skipped,
    },
    scriptlets,
    noScriptletHosts,
  };
}

/** Groups selectors into CSS rules of `chunk` selectors each. */
export function toHidingCss(selectors: string[], chunk = 128): string {
  const out: string[] = [];
  for (let i = 0; i < selectors.length; i += chunk) {
    out.push(`${selectors.slice(i, i + chunk).join(',\n')}\n{display:none!important}`);
  }
  return out.join('\n');
}
