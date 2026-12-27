/**
 * Where Velum changes pages: shared by the background (which injects) and the
 * request log's page activity (which reports what was injected).
 */
import {
  autoRejectScope,
  noAutoRejectHosts,
  noCosmeticHosts,
  noScriptletHosts,
  profileScope,
  withoutHosts,
  type GlobalSettings,
  type HostScope,
  type SiteSettings,
} from '../storage/settings';
import { CONSENT_RULESETS } from '../lists/catalog';
import { inScope } from './host-patterns';
import { testExclusions } from './fix';
import { activeUserView } from './user-filters-data';

/**
 * Where element hiding, scriptlets and cookie-banner auto-reject run: sites
 * above the Relaxed level, minus paused sites, sites where the user turned them
 * off (in Sites, or with site exceptions in their own filters), and sites in a
 * running “Fix this site” test. Auto-reject also follows its global switch.
 *
 * `consentHiding` is where the cookie-notice lists hide elements: a site with
 * auto-reject turned off leaves its banner to the user, who must be able to see it.
 */
export async function pageScopes(sites: Record<string, SiteSettings>, settings: GlobalSettings) {
  const [test, user] = await Promise.all([testExclusions(), activeUserView()]);
  const changesPages = profileScope(sites, settings.defaultProfile, (p) => p !== 'relaxed');
  const cosmetics = withoutHosts(changesPages, [...noCosmeticHosts(sites), ...user.noCosmetics, ...test.cosmetics]);
  return {
    cosmetics,
    consentHiding: withoutHosts(cosmetics, [...noAutoRejectHosts(sites), ...test.autoReject]),
    scriptlets: withoutHosts(changesPages, [...noScriptletHosts(sites), ...user.noScriptlets, ...test.scriptlets]),
    autoReject: autoRejectScope(sites, settings, test.autoReject),
  };
}

/**
 * The enabled lists that hide elements in a frame where `scope.cosmetics` applies.
 * Like auto-reject, the cookie-notice lists follow `site`, the one in the address
 * bar: a banner may sit in a consent platform's own frame.
 */
export const hidingLists = (enabled: string[], scope: { consentHiding: HostScope }, site: string): string[] =>
  inScope(site, scope.consentHiding) ? enabled : enabled.filter((id) => !CONSENT_RULESETS.includes(id));

/** Hostname of a web page URL, or null for other schemes. */
export function webHostname(url: string | undefined): string | null {
  try {
    const u = new URL(url ?? '');
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname : null;
  } catch {
    return null;
  }
}
