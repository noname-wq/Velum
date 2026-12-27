import type { Category } from '../engine/categories';

/**
 * Where a list's maintainers take reports (see `src/engine/report-core.ts`).
 * GitHub markdown templates are filled through `bodyField: 'body'`; issue
 * forms through the ids of their fields. Without `bodyField` the user pastes
 * the report text into the form.
 */
export interface ReportTracker {
  site: 'github' | 'gitlab';
  /** `owner/repository` (GitLab: the project path). */
  repo: string;
  /** GitHub issue template file. */
  template?: string;
  /** GitHub query parameter that takes the report text. */
  bodyField?: string;
  /** GitHub issue-form field that takes the page address. */
  pageField?: string;
  /** What the user should know before filing, shown on the report page. */
  note?: string;
}

const EASYLIST_TRACKER: ReportTracker = { site: 'github', repo: 'easylist/easylist', template: 'custom.md', bodyField: 'body' };
const UASSETS_TRACKER: ReportTracker = {
  site: 'github',
  repo: 'uBlockOrigin/uAssets',
  template: 'bug_report.yml',
  note:
    'uBlock Origin’s volunteers accept reports only for issues that also occur in uBlock Origin with its default lists. ' +
    'Check that first, and fill in their form completely.',
};
const ADGUARD_TRACKER: ReportTracker = {
  site: 'github',
  repo: 'AdguardTeam/AdguardFilters',
  template: 'bug_report.yml',
  bodyField: 'comments',
  pageField: 'url',
  note: 'In AdGuard’s form, choose “Other ad blocker” as the product and tick the lists you use.',
};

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
  /**
   * Languages of the sites a regional list covers, as primary language
   * subtags (`de`, `pt`). First-run setup suggests the list when the browser
   * prefers one of them.
   */
  languages?: string[];
  /** Public issue tracker of the list's maintainers, for reports from Velum. */
  report?: ReportTracker;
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
    report: EASYLIST_TRACKER,
    defaultEnabled: true,
  },
  {
    id: 'ubo-filters',
    name: 'uBlock filters',
    description: 'Fixes and additions maintained by the uBlock Origin team.',
    category: 'ads',
    url: 'https://ublockorigin.github.io/uAssets/filters/filters.txt',
    homepage: 'https://github.com/uBlockOrigin/uAssets',
    report: UASSETS_TRACKER,
    defaultEnabled: true,
    trusted: true,
  },
  {
    id: 'ubo-quick-fixes',
    name: 'uBlock filters – Quick fixes',
    description: 'Urgent fixes for sites that change often, such as YouTube.',
    category: 'ads',
    url: 'https://ublockorigin.github.io/uAssets/filters/quick-fixes.txt',
    homepage: 'https://github.com/uBlockOrigin/uAssets',
    report: UASSETS_TRACKER,
    defaultEnabled: true,
    trusted: true,
  },
  {
    id: 'ubo-unbreak',
    name: 'uBlock filters – Unbreak',
    description: 'Exceptions that repair sites broken by the other lists.',
    category: 'ads',
    url: 'https://ublockorigin.github.io/uAssets/filters/unbreak.txt',
    homepage: 'https://github.com/uBlockOrigin/uAssets',
    report: UASSETS_TRACKER,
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
    report: EASYLIST_TRACKER,
    defaultEnabled: true,
  },
  {
    id: 'ubo-privacy',
    name: 'uBlock filters – Privacy',
    description: 'Additional tracker and fingerprinting protection.',
    category: 'trackers',
    url: 'https://ublockorigin.github.io/uAssets/filters/privacy.txt',
    homepage: 'https://github.com/uBlockOrigin/uAssets',
    report: UASSETS_TRACKER,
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
    report: { site: 'gitlab', repo: 'malware-filter/urlhaus-filter' },
    defaultEnabled: true,
  },
  {
    id: 'phishing',
    name: 'Phishing URL Blocklist',
    description: 'Domains used for phishing, from OpenPhish, PhishTank and IPThreat.',
    category: 'security',
    url: 'https://malware-filter.gitlab.io/malware-filter/phishing-filter-domains.txt',
    homepage: 'https://gitlab.com/malware-filter/phishing-filter',
    report: { site: 'gitlab', repo: 'malware-filter/phishing-filter' },
    defaultEnabled: true,
  },
  {
    id: 'ubo-badware',
    name: 'uBlock filters – Badware risks',
    description: 'Scam, fake-download and malware sites collected by the uBlock Origin team.',
    category: 'security',
    url: 'https://ublockorigin.github.io/uAssets/filters/badware.txt',
    homepage: 'https://github.com/uBlockOrigin/uAssets',
    report: UASSETS_TRACKER,
    defaultEnabled: true,
    trusted: true,
  },
  {
    id: 'adguard-cookies',
    name: 'Cookie notices',
    description: 'Hides cookie consent banners. Velum also auto-rejects where it can.',
    category: 'annoyances',
    url: 'https://filters.adtidy.org/extension/ublock/filters/18.txt',
    homepage: 'https://adguard.com/kb/general/ad-filtering/adguard-filters/',
    report: ADGUARD_TRACKER,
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
    report: ADGUARD_TRACKER,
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
    report: ADGUARD_TRACKER,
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
    report: ADGUARD_TRACKER,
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
    report: ADGUARD_TRACKER,
    defaultEnabled: false,
    trusted: true,
    languages: ['uk'],
  },
  {
    id: 'adguard-german',
    name: 'German',
    description: 'Ads on German-language websites (includes EasyList Germany).',
    category: 'regional',
    url: 'https://filters.adtidy.org/extension/ublock/filters/6.txt',
    homepage: 'https://adguard.com/kb/general/ad-filtering/adguard-filters/',
    report: ADGUARD_TRACKER,
    defaultEnabled: false,
    trusted: true,
    languages: ['de'],
  },
  {
    id: 'adguard-french',
    name: 'French',
    description: 'Ads on French-language websites (includes Liste FR).',
    category: 'regional',
    url: 'https://filters.adtidy.org/extension/ublock/filters/16.txt',
    homepage: 'https://adguard.com/kb/general/ad-filtering/adguard-filters/',
    report: ADGUARD_TRACKER,
    defaultEnabled: false,
    trusted: true,
    languages: ['fr'],
  },
  {
    id: 'adguard-spanish-portuguese',
    name: 'Spanish & Portuguese',
    description: 'Ads on Spanish- and Portuguese-language websites.',
    category: 'regional',
    url: 'https://filters.adtidy.org/extension/ublock/filters/9.txt',
    homepage: 'https://adguard.com/kb/general/ad-filtering/adguard-filters/',
    report: ADGUARD_TRACKER,
    defaultEnabled: false,
    trusted: true,
    languages: ['es', 'pt'],
  },
  {
    id: 'adguard-dutch',
    name: 'Dutch',
    description: 'Ads on Dutch-language websites (includes EasyList Dutch).',
    category: 'regional',
    url: 'https://filters.adtidy.org/extension/ublock/filters/8.txt',
    homepage: 'https://adguard.com/kb/general/ad-filtering/adguard-filters/',
    report: ADGUARD_TRACKER,
    defaultEnabled: false,
    trusted: true,
    languages: ['nl'],
  },
  {
    id: 'adguard-turkish',
    name: 'Turkish',
    description: 'Ads on Turkish-language websites.',
    category: 'regional',
    url: 'https://filters.adtidy.org/extension/ublock/filters/13.txt',
    homepage: 'https://adguard.com/kb/general/ad-filtering/adguard-filters/',
    report: ADGUARD_TRACKER,
    defaultEnabled: false,
    trusted: true,
    languages: ['tr'],
  },
  {
    id: 'adguard-japanese',
    name: 'Japanese',
    description: 'Ads on Japanese-language websites.',
    category: 'regional',
    url: 'https://filters.adtidy.org/extension/ublock/filters/7.txt',
    homepage: 'https://adguard.com/kb/general/ad-filtering/adguard-filters/',
    report: ADGUARD_TRACKER,
    defaultEnabled: false,
    trusted: true,
    languages: ['ja'],
  },
  {
    id: 'adguard-chinese',
    name: 'Chinese',
    description: 'Ads on Chinese-language websites (includes EasyList China).',
    category: 'regional',
    url: 'https://filters.adtidy.org/extension/ublock/filters/224.txt',
    homepage: 'https://adguard.com/kb/general/ad-filtering/adguard-filters/',
    report: ADGUARD_TRACKER,
    defaultEnabled: false,
    trusted: true,
    languages: ['zh'],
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

/**
 * Regional lists for the browser's preferred languages (`navigator.languages`),
 * most preferred first. Language tags are matched on their primary subtag, so
 * `pt-BR` suggests the list for `pt`.
 */
export function suggestedLists(languages: readonly string[]): string[] {
  const out: string[] = [];
  for (const tag of languages) {
    const lang = tag.toLowerCase().split(/[-_]/)[0] ?? '';
    for (const l of CATALOG) {
      if (l.category === 'regional' && l.languages?.includes(lang) && !out.includes(l.id)) out.push(l.id);
    }
  }
  return out;
}
