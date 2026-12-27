/**
 * Link unwrapping: skip tracking redirectors and AMP caches.
 *
 * Search engines and social networks route outgoing links through their own
 * redirector (`google.com/url?q=…`, `l.facebook.com/l.php?u=…`), which logs
 * the click before sending the browser on. Velum matches those addresses with
 * dynamic rules (`privacy.ts`) and redirects them, before any request is
 * made, to its own `unwrap.html` page with the redirector URL in the
 * fragment. That page decodes the destination with `unwrapTarget` and
 * replaces itself with it, so the redirector never sees the click and the
 * Back button skips both.
 *
 * AMP cache and viewer addresses carry the publisher's address in their path
 * and are rewritten by the rule itself (`regexSubstitution`).
 *
 * Every pattern requires an http(s) destination, so a matched redirector can
 * always be unwrapped. This module is pure: it is shared by the background
 * and the unwrap page.
 */

/** Start of an http(s) URL as a query value, raw or percent-encoded. */
const HTTP_VALUE = 'https?(?::|%3[Aa])';
/** `?…name=` or `&…name=` in a query, for any of `names`. */
const query = (...names: string[]) => `\\?(?:.*&)?(?:${names.join('|')})=`;

const isHttp = (s: string) => {
  try {
    const u = new URL(s);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname;
  } catch {
    return false;
  }
};

/** First value of `names` in the query that is an http(s) URL. */
const param =
  (...names: string[]) =>
  (u: URL): string | null => {
    for (const n of names) for (const v of u.searchParams.getAll(n)) if (isHttp(v)) return v;
    return null;
  };

/** Bing's `u=a1<base64url>`. */
const bingTarget = (u: URL): string | null => {
  for (const v of u.searchParams.getAll('u')) {
    if (!v.startsWith('a1')) continue;
    try {
      const b64 = v.slice(2).replace(/-/g, '+').replace(/_/g, '/');
      const bytes = Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
      const s = new TextDecoder().decode(bytes);
      if (isHttp(s)) return s;
    } catch {
      // Not base64: leave the link alone.
    }
  }
  return null;
};

/** Yahoo's `/…/RU=<encoded>/RK=…` path segment. */
const yahooTarget = (u: URL): string | null => {
  const m = /\/RU=([^/]+)\//.exec(u.pathname);
  if (!m) return null;
  try {
    const s = decodeURIComponent(m[1]!);
    return isHttp(s) ? s : null;
  } catch {
    return null;
  }
};

export interface Redirector {
  name: string;
  /** RE2-compatible, case-sensitive; matches only when an http(s) destination is present. */
  pattern: string;
  target: (u: URL) => string | null;
}

/**
 * Redirectors whose destination is in the address. Not included on purpose:
 * Microsoft Defender Safe Links and similar scanners an organisation chose,
 * and shorteners such as `t.co`, whose destination only their server knows.
 */
export const REDIRECTORS: Redirector[] = [
  {
    name: 'Google',
    pattern: `^https?://www\\.google\\.[a-z.]{2,6}/url${query('q', 'url')}${HTTP_VALUE}`,
    target: param('q', 'url'),
  },
  { name: 'YouTube', pattern: `^https://www\\.youtube\\.com/redirect${query('q')}${HTTP_VALUE}`, target: param('q') },
  {
    name: 'Facebook',
    pattern: `^https://lm?\\.(?:facebook|messenger)\\.com/l\\.php${query('u')}${HTTP_VALUE}`,
    target: param('u'),
  },
  {
    name: 'Instagram and Threads',
    pattern: `^https://l\\.(?:instagram\\.com|threads\\.(?:net|com))/${query('u')}${HTTP_VALUE}`,
    target: param('u'),
  },
  { name: 'Reddit', pattern: `^https://out\\.reddit\\.com/[^?]*${query('url')}${HTTP_VALUE}`, target: param('url') },
  {
    name: 'LinkedIn',
    pattern: `^https://www\\.linkedin\\.com/redir/redirect${query('url')}${HTTP_VALUE}`,
    target: param('url'),
  },
  {
    name: 'Steam',
    pattern: `^https://steamcommunity\\.com/linkfilter/${query('u', 'url')}${HTTP_VALUE}`,
    target: param('u', 'url'),
  },
  {
    name: 'VK',
    pattern: `^https://(?:m\\.)?vk\\.(?:com|ru)/away\\.php${query('to')}${HTTP_VALUE}`,
    target: param('to'),
  },
  { name: 'Slack', pattern: `^https://slack-redir\\.net/link${query('url')}${HTTP_VALUE}`, target: param('url') },
  { name: 'Tumblr', pattern: `^https://t\\.umblr\\.com/redirect${query('z')}${HTTP_VALUE}`, target: param('z') },
  { name: 'DuckDuckGo', pattern: `^https://duckduckgo\\.com/l/${query('uddg')}${HTTP_VALUE}`, target: param('uddg') },
  // `aHR0c` is base64 for “http”.
  { name: 'Bing', pattern: `^https://www\\.bing\\.com/ck/a${query('u')}a1aHR0c`, target: bingTarget },
  { name: 'Yahoo', pattern: '^https://r\\.search\\.yahoo\\.com/.*/RU=https?%3[Aa]', target: yahooTarget },
];

const HOST_PATH = '([a-z0-9-]+(?:\\.[a-z0-9-]+)+(?:[/?].*)?)';

export interface AmpRewrite {
  name: string;
  /** RE2-compatible; group 1 is the publisher's host and path. */
  pattern: string;
}

/** AMP addresses that carry the publisher's https address after `/s/`. */
export const AMP_REWRITES: AmpRewrite[] = [
  { name: 'Google AMP viewer', pattern: `^https://www\\.google\\.[a-z.]{2,6}/amp/s/${HOST_PATH}$` },
  { name: 'AMP cache', pattern: `^https://[a-z0-9-]+\\.cdn\\.ampproject\\.org/[cv]/s/${HOST_PATH}$` },
];

/**
 * Where `url` leads once unwrapped, or `null` when it is not a redirector or
 * AMP address Velum knows. Mirrors what the rules and `unwrap.html` do.
 */
export function unwrapTarget(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const bare = url.split('#')[0]!;
  for (const r of REDIRECTORS) if (new RegExp(r.pattern).test(bare)) return r.target(u);
  for (const a of AMP_REWRITES) {
    const m = new RegExp(a.pattern).exec(bare);
    if (m) return isHttp(`https://${m[1]}`) ? `https://${m[1]}` : null;
  }
  return null;
}

/** Path of the unwrap page in the extension. */
export const UNWRAP_PAGE = '/unwrap.html';

/** “Continue anyway” from the unwrap page: open this redirector address in the tab. */
export interface UnwrapMessage {
  type: 'unwrap:proceed';
  url: string;
  /** The list whose `$urlskip` filter matched the address, if one did (`url-skip-core.ts`). */
  rulesetId?: string;
}

export const isUnwrapMessage = (m: unknown): m is UnwrapMessage =>
  typeof m === 'object' &&
  m !== null &&
  (m as UnwrapMessage).type === 'unwrap:proceed' &&
  typeof (m as UnwrapMessage).url === 'string' &&
  ['string', 'undefined'].includes(typeof (m as UnwrapMessage).rulesetId);
