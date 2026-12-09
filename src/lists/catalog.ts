import type { Category } from '../engine/categories';

export interface FilterList {
  id: string;
  name: string;
  description: string;
  category: Category | 'security' | 'regional';
  url: string;
  homepage: string;
  defaultEnabled: boolean;
  /**
   * Maintained by a team whose lists are trusted to use `trusted-*` scriptlets
   * (which can, for example, write arbitrary cookies or page content).
   */
  trusted?: boolean;
  /**
   * Hides cookie-consent banners. Where cookie auto-reject runs, its
   * site-specific hiding waits until auto-reject has answered the banner.
   */
  consent?: boolean;
}

/**
 * DNR static ruleset id for a list: `<category>-<listId>`. The prefix is how
 * matched rules are mapped back to a user-facing category (see
 * `src/engine/categories.ts`). Regional lists block ads; security lists map to
 * `security`.
 */
export function rulesetIdFor(list: Pick<FilterList, 'id' | 'category'>): string {
  const prefix = list.category === 'regional' ? 'ads' : list.category;
  return `${prefix}-${list.id}`;
}

/**
 * Curated filter-list catalogue. `scripts/build-lists.ts` downloads these at
 * build time, compiles network filters to DNR static rulesets and cosmetic
 * filters to CSS / per-host selector indexes.
 */
export const CATALOG: FilterList[] = [
  {
    id: 'easylist',
    name: 'EasyList',
    description: 'The primary filter list that removes most adverts from international pages.',
    category: 'ads',
    url: 'https://easylist.to/easylist/easylist.txt',
    homepage: 'https://easylist.to/',
    defaultEnabled: true,
  },
  {
    id: 'ubo-filters',
    name: 'uBlock filters',
    description: 'Fixes and additions maintained by the uBlock Origin team.',
    category: 'ads',
    url: 'https://ublockorigin.github.io/uAssets/filters/filters.txt',
    homepage: 'https://github.com/uBlockOrigin/uAssets',
    defaultEnabled: true,
    trusted: true,
  },
  {
    id: 'easyprivacy',
    name: 'EasyPrivacy',
    description: 'Removes tracking scripts, web bugs and analytics beacons.',
    category: 'trackers',
    url: 'https://easylist.to/easylist/easyprivacy.txt',
    homepage: 'https://easylist.to/',
    defaultEnabled: true,
  },
  {
    id: 'ubo-privacy',
    name: 'uBlock filters – Privacy',
    description: 'Additional tracker and fingerprinting protection.',
    category: 'trackers',
    url: 'https://ublockorigin.github.io/uAssets/filters/privacy.txt',
    homepage: 'https://github.com/uBlockOrigin/uAssets',
    defaultEnabled: true,
    trusted: true,
  },
  {
    id: 'peter-lowe',
    name: "Peter Lowe's list",
    description: 'Compact hosts list of ad and tracking servers.',
    category: 'ads',
    url: 'https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblock&showintro=0&mimetype=plaintext',
    homepage: 'https://pgl.yoyo.org/adservers/',
    defaultEnabled: true,
  },
  {
    id: 'urlhaus',
    name: 'Malicious URL Blocklist',
    description: 'Domains currently serving malware, from the URLhaus feed.',
    category: 'security',
    url: 'https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-domains-online.txt',
    homepage: 'https://gitlab.com/malware-filter/urlhaus-filter',
    defaultEnabled: true,
  },
  {
    id: 'phishing',
    name: 'Phishing URL Blocklist',
    description: 'Domains used for phishing, from OpenPhish, PhishTank and IPThreat.',
    category: 'security',
    url: 'https://malware-filter.gitlab.io/malware-filter/phishing-filter-domains.txt',
    homepage: 'https://gitlab.com/malware-filter/phishing-filter',
    defaultEnabled: true,
  },
  {
    id: 'adguard-cookies',
    name: 'Cookie notices',
    description: 'Hides cookie consent banners. Velum also auto-rejects where it can.',
    category: 'annoyances',
    url: 'https://filters.adtidy.org/extension/ublock/filters/18.txt',
    homepage: 'https://adguard.com/kb/general/ad-filtering/adguard-filters/',
    defaultEnabled: true,
    trusted: true,
    consent: true,
  },
  {
    id: 'adguard-popups',
    name: 'Pop-ups & newsletters',
    description: 'Subscription prompts, push-notification nags and overlays.',
    category: 'annoyances',
    url: 'https://filters.adtidy.org/extension/ublock/filters/19.txt',
    homepage: 'https://adguard.com/kb/general/ad-filtering/adguard-filters/',
    defaultEnabled: true,
    trusted: true,
  },
  {
    id: 'adguard-mobile-app',
    name: '“Open in app” banners',
    description: 'Hides banners pushing you to install a site’s mobile app.',
    category: 'annoyances',
    url: 'https://filters.adtidy.org/extension/ublock/filters/20.txt',
    homepage: 'https://adguard.com/kb/general/ad-filtering/adguard-filters/',
    defaultEnabled: false,
    trusted: true,
  },
  {
    id: 'adguard-widgets',
    name: 'Chat & social widgets',
    description: 'Support chats, share bars and other floating widgets.',
    category: 'annoyances',
    url: 'https://filters.adtidy.org/extension/ublock/filters/22.txt',
    homepage: 'https://adguard.com/kb/general/ad-filtering/adguard-filters/',
    defaultEnabled: false,
    trusted: true,
  },
  {
    id: 'adguard-ukrainian',
    name: 'Ukrainian',
    description: 'Ads on Ukrainian-language websites.',
    category: 'regional',
    url: 'https://filters.adtidy.org/extension/ublock/filters/23.txt',
    homepage: 'https://adguard.com/kb/general/ad-filtering/adguard-filters/',
    defaultEnabled: false,
    trusted: true,
  },
];

export const CATEGORY_LABELS: Record<FilterList['category'], string> = {
  ads: 'Ads',
  trackers: 'Privacy',
  annoyances: 'Annoyances',
  security: 'Security',
  regional: 'Regional',
  other: 'Other',
};

/** Ruleset ids of the lists that hide cookie-consent banners. */
export const CONSENT_RULESETS: readonly string[] = CATALOG.filter((l) => l.consent).map(rulesetIdFor);
