/**
 * Splits a preprocessed filter list into network filters (fed to the DNR
 * converter) and cosmetic filters (compiled to CSS), and extracts per-site
 * cosmetic exceptions (`$generichide`, `$elemhide`, `$document`).
 */
import { parse as parseCss } from 'css-tree';

export interface CosmeticResult {
  /** Selectors applied on every site. */
  generic: string[];
  /** host (or `entity.*`) → selectors. */
  specific: Map<string, Set<string>>;
  /** Sites where generic cosmetic filters must not apply. */
  genericHideHosts: Set<string>;
  /** Sites where no cosmetic filters apply at all. */
  elemHideHosts: Set<string>;
  skipped: { procedural: number; scriptlet: number; invalid: number; negatedOnly: number };
}

export interface SplitResult {
  network: string[];
  cosmetic: CosmeticResult;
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

function addSpecific(map: Map<string, Set<string>>, host: string, selector: string) {
  let set = map.get(host);
  if (!set) map.set(host, (set = new Set()));
  set.add(selector);
}

export function splitList(text: string): SplitResult {
  const network: string[] = [];
  const generic = new Set<string>();
  const specific = new Map<string, Set<string>>();
  const genericExceptions = new Set<string>();
  const specificExceptions: [string, string][] = [];
  const genericHideHosts = new Set<string>();
  const elemHideHosts = new Set<string>();
  const skipped = { procedural: 0, scriptlet: 0, invalid: 0, negatedOnly: 0 };

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('!') || line.startsWith('[')) continue;
    // `#` starts a hosts-file comment, but `##` / `#@#` / `#?#` are generic cosmetic filters.
    if (line.startsWith('#') && !/^#@?[#?$%]/.test(line)) continue;

    const c = COSMETIC_RE.exec(line);
    if (c) {
      const [, domainsPart = '', sep = '', body = ''] = c;
      if (sep !== '##' && sep !== '#@#') {
        // #?# procedural, #$# CSS injection, #%# JS — not supported yet.
        if (sep.includes('%') || sep.includes('$')) skipped.scriptlet++;
        else skipped.procedural++;
        continue;
      }
      if (body.startsWith('+js(')) {
        skipped.scriptlet++;
        continue;
      }
      if (body.startsWith('^') || !isValidSelector(body)) {
        if (EXTENDED_SYNTAX.test(body) || body.startsWith('^')) skipped.procedural++;
        else skipped.invalid++;
        continue;
      }
      const domains = domainsPart ? domainsPart.split(',').map((d) => d.trim()).filter(Boolean) : [];
      const positives = domains.filter((d) => !d.startsWith('~'));
      const negated = domains.length > 0 && positives.length === 0;

      if (sep === '#@#') {
        if (positives.length === 0) genericExceptions.add(body);
        else for (const host of positives) specificExceptions.push([host, body]);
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
      if (opts.some((o) => o === 'elemhide' || o === 'ehide' || o === 'document' || o === 'doc')) {
        elemHideHosts.add(ex[1].toLowerCase());
      } else if (opts.some((o) => o === 'generichide' || o === 'ghide')) {
        genericHideHosts.add(ex[1].toLowerCase());
      }
      // $document exceptions are also real network allow rules; keep the line.
      if (!opts.every((o) => ['elemhide', 'ehide', 'generichide', 'ghide', 'specifichide', 'shide'].includes(o))) {
        network.push(line);
      }
      continue;
    }

    network.push(line);
  }

  // A generic selector excepted anywhere is dropped from the generic set:
  // generic CSS is injected statically and cannot be lifted per site.
  for (const [host, sel] of specificExceptions) {
    specific.get(host.toLowerCase())?.delete(sel);
    generic.delete(sel);
  }
  // A domain-less `#@#sel` lifts the selector everywhere.
  for (const sel of genericExceptions) generic.delete(sel);
  for (const [host, set] of specific) {
    for (const sel of genericExceptions) set.delete(sel);
    if (set.size === 0) specific.delete(host);
  }

  return {
    network,
    cosmetic: { generic: [...generic], specific, genericHideHosts, elemHideHosts, skipped },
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
