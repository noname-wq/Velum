/**
 * The network rules API, per browser.
 *
 * Background modules build rules in `declarativeNetRequest` form and hand them
 * to `net()`: on Chromium that is the browser's own API; on Firefox it is
 * Velum's blocking `webRequest` engine (`webrequest.ts`), which applies the
 * same rules with the same ids and priorities. Never call
 * `browser.declarativeNetRequest` directly, or Firefox loses the rules.
 *
 * Background only: on Firefox the rules live in the background's memory, and
 * the engine registers itself (`useWebRequestEngine`), so pages that import
 * rule helpers (the popup through `dnr.ts`) never bundle it.
 */
import { browser } from 'wxt/browser';

type Dnr = typeof browser.declarativeNetRequest;

export type NetApi = Pick<
  Dnr,
  | 'getDynamicRules'
  | 'updateDynamicRules'
  | 'getSessionRules'
  | 'updateSessionRules'
  | 'getEnabledRulesets'
  | 'updateEnabledRulesets'
  | 'getAvailableStaticRuleCount'
  | 'getDisabledRuleIds'
  | 'updateStaticRules'
  | 'getMatchedRules'
  | 'isRegexSupported'
  | 'setExtensionActionOptions'
>;

/** Whether this build filters requests with blocking `webRequest` (Firefox) instead of DNR. */
export const USES_WEBREQUEST: boolean = import.meta.env.FIREFOX;

let engine: NetApi | null = null;

/** Called by `startWebRequestEngine` (Firefox background). */
export function useWebRequestEngine(api: NetApi): void {
  engine = api;
}

export function net(): NetApi {
  if (!USES_WEBREQUEST) return browser.declarativeNetRequest;
  if (!engine) throw new Error('Network rules are available in the background only');
  return engine;
}
