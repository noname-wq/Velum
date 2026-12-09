/**
 * Where Velum changes pages: shared by the background (which injects) and the
 * request log's page activity (which reports what was injected).
 */
import {
  autoRejectScope,
  noCosmeticHosts,
  noScriptletHosts,
  profileScope,
  withoutHosts,
  type GlobalSettings,
  type SiteSettings,
} from '../storage/settings';
import { testExclusions } from './fix';
import { activeUserView } from './user-filters-data';

/**
 * Where element hiding, scriptlets and cookie-banner auto-reject run: sites
 * above the Relaxed level, minus paused sites, sites where the user turned them
 * off (in Sites, or with site exceptions in their own filters), and sites in a
 * running “Fix this site” test. Auto-reject also follows its global switch.
 */
export async function pageScopes(sites: Record<string, SiteSettings>, settings: GlobalSettings) {
  const [test, user] = await Promise.all([testExclusions(), activeUserView()]);
  const changesPages = profileScope(sites, settings.defaultProfile, (p) => p !== 'relaxed');
  return {
    cosmetics: withoutHosts(changesPages, [...noCosmeticHosts(sites), ...user.noCosmetics, ...test.cosmetics]),
    scriptlets: withoutHosts(changesPages, [...noScriptletHosts(sites), ...user.noScriptlets, ...test.scriptlets]),
    autoReject: autoRejectScope(sites, settings, test.autoReject),
  };
}

/** Hostname of a web page URL, or null for other schemes. */
export function webHostname(url: string | undefined): string | null {
  try {
    const u = new URL(url ?? '');
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname : null;
  } catch {
    return null;
  }
}
