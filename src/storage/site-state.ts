/**
 * What applies to a page, for the popup. Settings are stored per host and the
 * rules made from them cover the host's subdomains, so a page on
 * `news.example.com` may be paused, or have its level, through `example.com`.
 * This reads the state the way the engine applies it and says where it is set.
 */
import { inScope } from '../engine/host-patterns';
import { atLeast, coveringHosts, profileScope, type Profile, type SiteSettings } from './settings';

export interface SiteState {
  /** false while the site, or a parent domain, is paused. */
  enabled: boolean;
  /** The host whose pause applies (the highest, when several do). */
  pausedAt?: string;
  /** The protection level in effect. */
  profile: Profile;
  /** The host the level is set on; none when the default level applies. */
  profileAt?: string;
  /** false where cookie banners are not rejected for this site (the global switch aside). */
  autoReject: boolean;
  /** The host automatic rejection is switched off on. */
  autoRejectOffAt?: string;
}

/** The state of a page on `hostname`, from the sites in effect (`getSites`). */
export function siteState(sites: Record<string, SiteSettings>, defaultProfile: Profile, hostname: string): SiteState {
  const hosts = coveringHosts(sites, hostname);
  const applies = (test: (p: Profile) => boolean) => inScope(hostname, profileScope(sites, defaultProfile, test));
  const pausedAt = hosts.find((h) => !sites[h]!.enabled);
  const profileAt = hosts.find((h) => sites[h]!.profile !== undefined);
  const autoRejectOffAt = hosts.find((h) => sites[h]!.autoReject === false);
  return {
    enabled: pausedAt === undefined,
    ...(pausedAt ? { pausedAt } : {}),
    profile: applies((p) => atLeast(p, 'lockdown'))
      ? 'lockdown'
      : applies((p) => atLeast(p, 'strict'))
        ? 'strict'
        : applies((p) => p !== 'relaxed')
          ? 'balanced'
          : 'relaxed',
    ...(profileAt ? { profileAt } : {}),
    autoReject: autoRejectOffAt === undefined,
    ...(autoRejectOffAt ? { autoRejectOffAt } : {}),
  };
}
