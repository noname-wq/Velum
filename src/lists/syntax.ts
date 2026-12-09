/**
 * Line shapes of adblock filter syntax, shared by the list compiler
 * (`scripts/lib/split.ts`) and the runtime parser of the user's own filters.
 */

/** `domains` `separator` `body` of a cosmetic or scriptlet filter (`##`, `#@#`, `#?#`, `#$#`, `#%#`…). */
export const COSMETIC_RE = /^([^\s/|$#]*)(#@?#|#@?\?#|#@?\$\??#|#@?%#)(.*)$/;
/** Hosts-file lines: `0.0.0.0 host`. */
export const HOSTS_RE = /^(?:0\.0\.0\.0|127\.0\.0\.1|::1?)\s+([\w.-]+)\s*(?:#.*)?$/;
/** A bare host name (hosts-style lists). */
export const PLAIN_HOST_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
/** `@@||host^$options`: a site exception. */
export const SITE_EXCEPTION_RE = /^@@\|\|([\w.-]+)\^?\$(.+)$/;

/** Options of a site exception that lift element hiding everywhere on the site. */
export const ELEMHIDE_OPTIONS = ['elemhide', 'ehide', 'document', 'doc'];
/** Options that lift generic element hiding on the site. */
export const GENERICHIDE_OPTIONS = ['generichide', 'ghide'];
/**
 * Options that turn scriptlets off on the site. Scriptlets are site-specific
 * cosmetic filtering in uBlock Origin, so the exceptions that lift it (and
 * AdGuard's `$jsinject`) disable them.
 */
export const NO_SCRIPTLET_OPTIONS = ['document', 'doc', 'elemhide', 'ehide', 'specifichide', 'shide', 'jsinject'];
/** Options with no network meaning: a site exception made only of these is not a network filter. */
export const COSMETIC_ONLY_OPTIONS = ['elemhide', 'ehide', 'generichide', 'ghide', 'specifichide', 'shide', 'jsinject'];
