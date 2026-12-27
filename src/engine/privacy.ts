/**
 * Privacy beyond blocking: clean links, link unwrapping and Global Privacy
 * Control.
 *
 * Both are dynamic rules at `USER_PRIORITY - 1`, so the `allowAllRequests`
 * rule of paused sites (and of a running “Fix this site” test) outranks them
 * and leaves those pages untouched, while list exceptions do not.
 *
 * - Clean links: `redirect` rules whose `queryTransform` drops known
 *   tracking parameters from pages and frames. Their regexes match only URLs
 *   that carry one of them, so other navigations are never redirected. The
 *   parameters are split over several rules to stay within Chrome's RE2
 *   memory budget per regex.
 * - Link unwrapping: `redirect` rules for known tracking redirectors (to
 *   the `unwrap.html` page, which goes on to the destination) and AMP
 *   addresses (straight to the publisher's page). See `unwrap.ts`, and
 *   `url-skip-core.ts` for the redirectors that filter lists name.
 * - Global Privacy Control: one `modifyHeaders` rule that sends `Sec-GPC: 1`,
 *   plus `gpc.js`, registered in the page's main world, which exposes
 *   `navigator.globalPrivacyControl` (https://w3c.github.io/gpc/).
 */
import { browser } from 'wxt/browser';
import { net } from './net';
import { USER_PRIORITY } from './dnr';
import { excludePatterns } from './host-patterns';
import { AMP_REWRITES, isUnwrapMessage, REDIRECTORS, UNWRAP_PAGE } from './unwrap';
import { SKIP_PRIORITY } from './url-skip-core';

export const GPC_RULE_ID = 4;
/** Clean-links rules take ids `CLEAN_LINKS_RULE_BASE..CLEAN_LINKS_RULE_BASE + 19`. */
export const CLEAN_LINKS_RULE_BASE = 10;
const CLEAN_LINKS_RULE_MAX = 20;
/** Link-unwrapping rules take ids `UNWRAP_RULE_BASE..UNWRAP_RULE_BASE + 19`. */
export const UNWRAP_RULE_BASE = 30;
const UNWRAP_RULE_MAX = 20;
/** Parameters per clean-links regex; more exceeds Chrome's RE2 memory budget. */
const PARAMS_PER_RULE = 8;
export const GPC_SCRIPT_ID = 'velum-gpc';

/**
 * Query parameters that only identify a click or a campaign. Each one is
 * global: no site needs it to show the page. Exact names only, since DNR
 * removes parameters by name.
 */
export const TRACKING_PARAMS = [
  // Campaign tags (Google Analytics and many others)
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id', 'utm_name',
  'utm_cid', 'utm_reader', 'utm_referrer', 'utm_social', 'utm_social-type', 'utm_brand',
  'utm_place', 'utm_pubreferrer', 'utm_swu', 'utm_viz_id',
  // Ad click identifiers
  'fbclid', 'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'yclid', 'ysclid',
  'twclid', 'ttclid', 'li_fat_id', 'epik', 'rb_clickid', 's_cid', '_openstat',
  // Email and marketing automation
  'mc_eid', 'mkt_tok', '_hsenc', '_hsmi', '__hsfp', '__hssc', '__hstc', 'vero_id', 'vero_conv',
  'oly_anon_id', 'oly_enc_id', '_branch_match_id', 'igshid',
] as const;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Regexes (case-sensitive) that together match a URL whose query carries a tracking parameter. */
export const TRACKING_PARAM_REGEXES: string[] = Array.from(
  { length: Math.ceil(TRACKING_PARAMS.length / PARAMS_PER_RULE) },
  (_, i) => {
    const names = TRACKING_PARAMS.slice(i * PARAMS_PER_RULE, (i + 1) * PARAMS_PER_RULE).map(escapeRe);
    return `[?&](?:${names.join('|')})(?:=|&|#|$)`;
  },
);
if (TRACKING_PARAM_REGEXES.length > CLEAN_LINKS_RULE_MAX) throw new Error('Too many clean-links rules');

/** Whether `url` carries a tracking parameter that clean links removes. */
export function hasTrackingParam(url: string): boolean {
  const target = url.split('#')[0]!;
  return TRACKING_PARAM_REGEXES.some((re) => new RegExp(re).test(target));
}

/** `url` without its tracking parameters (what the redirect rule produces). */
export function cleanUrl(url: string): string {
  const u = new URL(url);
  const drop = new Set<string>(TRACKING_PARAMS);
  for (const key of [...u.searchParams.keys()]) if (drop.has(key)) u.searchParams.delete(key);
  return u.toString();
}

/** Every resource type the browser knows; Firefox rejects a rule naming Chromium-only ones. */
export const ALL_RESOURCE_TYPES = [
  'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest',
  'ping', 'csp_report', 'media', 'websocket', 'other',
  ...(import.meta.env.FIREFOX ? [] : ['webtransport', 'webbundle']),
] as `${Browser.declarativeNetRequest.ResourceType}`[];

export interface PrivacyOptions {
  cleanLinks: boolean;
  unwrapLinks: boolean;
  gpc: boolean;
}

/** Full URL of the unwrap page (`runtime.getURL(UNWRAP_PAGE)`). */
export const unwrapPageUrl = () => browser.runtime.getURL(UNWRAP_PAGE as '/');

export function privacyRules(
  opts: PrivacyOptions,
  unwrapPage = unwrapPageUrl(),
): Browser.declarativeNetRequest.Rule[] {
  const rules: Browser.declarativeNetRequest.Rule[] = [];
  if (opts.unwrapLinks) {
    const rewrite = (id: number, regexFilter: string, regexSubstitution: string) =>
      rules.push({
        id,
        priority: USER_PRIORITY - 1,
        action: { type: 'redirect', redirect: { regexSubstitution } },
        condition: { regexFilter, isUrlFilterCaseSensitive: true, resourceTypes: ['main_frame'] },
      } as Browser.declarativeNetRequest.Rule);
    // The redirector URL travels in the fragment, so it is never sent anywhere. The filter
    // matches the whole address: Chrome (and Velum's Firefox engine) keep the unmatched rest
    // after the substitution, Firefox's own DNR drops it, so `\\0` must already be all of it.
    REDIRECTORS.forEach((r, i) => rewrite(UNWRAP_RULE_BASE + i, `${r.pattern}.*`, `${unwrapPage}#\\0`));
    AMP_REWRITES.forEach((a, i) => rewrite(UNWRAP_RULE_BASE + REDIRECTORS.length + i, a.pattern, 'https://\\1'));
  }
  if (opts.cleanLinks)
    TRACKING_PARAM_REGEXES.forEach((regexFilter, i) =>
      rules.push({
        id: CLEAN_LINKS_RULE_BASE + i,
        priority: USER_PRIORITY - 1,
        action: {
          type: 'redirect',
          // Every rule removes every parameter: only one redirect applies per request.
          redirect: { transform: { queryTransform: { removeParams: [...TRACKING_PARAMS] } } },
        },
        condition: { regexFilter, isUrlFilterCaseSensitive: true, resourceTypes: ['main_frame', 'sub_frame'] },
      } as Browser.declarativeNetRequest.Rule),
    );
  if (opts.gpc)
    rules.push({
      id: GPC_RULE_ID,
      priority: USER_PRIORITY - 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [{ header: 'Sec-GPC', operation: 'set', value: '1' }],
      },
      // Every resource type. Without `resourceTypes` a rule skips `main_frame`.
      condition: { resourceTypes: ALL_RESOURCE_TYPES },
    } as Browser.declarativeNetRequest.Rule);
  return rules;
}

if (REDIRECTORS.length + AMP_REWRITES.length > UNWRAP_RULE_MAX) throw new Error('Too many link-unwrapping rules');

const PRIVACY_RULE_IDS = [
  GPC_RULE_ID,
  ...Array.from({ length: CLEAN_LINKS_RULE_MAX }, (_, i) => CLEAN_LINKS_RULE_BASE + i),
  ...Array.from({ length: UNWRAP_RULE_MAX }, (_, i) => UNWRAP_RULE_BASE + i),
];

export async function syncPrivacyRules(opts: PrivacyOptions): Promise<void> {
  await net().updateDynamicRules({
    removeRuleIds: PRIVACY_RULE_IDS,
    addRules: privacyRules(opts),
  });
}

/** Registers `gpc.js` on every site except `pausedHosts`, or removes it. */
export async function syncGpcScript(enabled: boolean, pausedHosts: string[]): Promise<void> {
  const [current] = await browser.scripting.getRegisteredContentScripts({ ids: [GPC_SCRIPT_ID] });
  if (!enabled) {
    if (current) await browser.scripting.unregisterContentScripts({ ids: [GPC_SCRIPT_ID] });
    return;
  }
  const exclude = excludePatterns(pausedHosts);
  const same = (a: string[] = [], b: string[] = []) => a.length === b.length && a.every((x, i) => x === b[i]);
  if (current && same(current.excludeMatches, exclude)) return;
  const script = {
    id: GPC_SCRIPT_ID,
    js: ['gpc.js'],
    matches: ['http://*/*', 'https://*/*'],
    excludeMatches: exclude,
    allFrames: true,
    runAt: 'document_start' as const,
    world: 'MAIN' as const,
    persistAcrossSessions: true,
  };
  if (current) await browser.scripting.updateContentScripts([script]);
  else await browser.scripting.registerContentScripts([script]);
}

export const isCleanLinksRule = (ruleId: number) =>
  ruleId >= CLEAN_LINKS_RULE_BASE && ruleId < CLEAN_LINKS_RULE_BASE + CLEAN_LINKS_RULE_MAX;
export const isUnwrapRule = (ruleId: number) => ruleId >= UNWRAP_RULE_BASE && ruleId < UNWRAP_RULE_BASE + UNWRAP_RULE_MAX;

/**
 * Session rules for “Continue anyway” on the unwrap page (one per tab) take
 * ids from `UNWRAP_BYPASS_RULE_MAX` down, below the malicious-site warning's
 * range and far above tab ids (“Fix this site” tests).
 */
const UNWRAP_BYPASS_RULE_MAX = 2_099_999_999;
const UNWRAP_BYPASS_RULE_MIN = 2_000_000_000;
export const isUnwrapBypassRule = (ruleId: number) =>
  ruleId >= UNWRAP_BYPASS_RULE_MIN && ruleId <= UNWRAP_BYPASS_RULE_MAX;

/**
 * The rule that lets one redirector address through in one tab: `allow` at
 * the unwrap rules' priority (an `allow` wins a tie with a `redirect`), for
 * addresses that begin with that one and the top frame only. A regular
 * expression would name it exactly, but Chrome refuses one as long as many of
 * these addresses are.
 */
export function unwrapBypassRule(
  id: number,
  tabId: number,
  url: string,
  priority = USER_PRIORITY - 1,
): Browser.declarativeNetRequest.Rule {
  return {
    id,
    priority,
    action: { type: 'allow' },
    condition: {
      urlFilter: `|${url.split('#')[0]!}`,
      isUrlFilterCaseSensitive: true,
      tabIds: [tabId],
      resourceTypes: ['main_frame'],
    },
  } as Browser.declarativeNetRequest.Rule;
}

/** Whether a sender is the unwrap page (it may run at the per-session address). */
function isUnwrapPage(url: string | undefined): boolean {
  try {
    const u = new URL(url ?? '');
    return (u.protocol === 'chrome-extension:' || u.protocol === 'moz-extension:') && u.pathname === UNWRAP_PAGE;
  } catch {
    return false;
  }
}

let unwrapBypassQueue: Promise<unknown> = Promise.resolve();
const queueUnwrapBypass = <T>(job: () => Promise<T>): Promise<T> => {
  const run = unwrapBypassQueue.then(job);
  unwrapBypassQueue = run.catch(() => {});
  return run;
};

async function unwrapBypassOf(tabId: number) {
  const rules = await net().getSessionRules();
  return { rules, rule: rules.find((r) => isUnwrapBypassRule(r.id) && r.condition.tabIds?.includes(tabId)) };
}

/**
 * Answers “Continue anyway” on the unwrap page: lets that tab open the
 * redirector address once more without being unwrapped. Only addresses of a
 * known redirector are accepted, so the rule cannot lift anything else;
 * `isSkippedBy` knows those that a list's `$urlskip` filters name.
 */
export function startUnwrapBypass(isSkippedBy: (rulesetId: string, url: string) => Promise<boolean>): void {
  browser.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
    if (!isUnwrapMessage(msg)) return;
    const tabId = sender.tab?.id;
    const bare = msg.url.split('#')[0]!;
    if (
      tabId === undefined ||
      sender.frameId !== 0 ||
      sender.id !== browser.runtime.id ||
      !isUnwrapPage(sender.url) ||
      (msg.rulesetId === undefined && !REDIRECTORS.some((r) => new RegExp(r.pattern).test(bare)))
    ) {
      sendResponse(false);
      return;
    }
    void queueUnwrapBypass(async () => {
      if (msg.rulesetId !== undefined && !(await isSkippedBy(msg.rulesetId, bare))) return false;
      const { rules, rule } = await unwrapBypassOf(tabId);
      const used = new Set(rules.map((r) => r.id));
      let id = rule?.id ?? UNWRAP_BYPASS_RULE_MAX;
      while (!rule && used.has(id)) id--;
      if (id < UNWRAP_BYPASS_RULE_MIN) return false;
      await net().updateSessionRules({
        removeRuleIds: [id],
        addRules: [unwrapBypassRule(id, tabId, bare, msg.rulesetId === undefined ? undefined : SKIP_PRIORITY)],
      });
      return true;
    }).then(sendResponse, () => sendResponse(false));
    return true;
  });

  browser.tabs.onRemoved.addListener((tabId) => {
    void queueUnwrapBypass(async () => {
      const { rule } = await unwrapBypassOf(tabId);
      if (rule) await net().updateSessionRules({ removeRuleIds: [rule.id] });
    }).catch(() => {});
  });
}
