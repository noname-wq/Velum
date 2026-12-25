/**
 * Registrable domains by the Public Suffix List (bundled with `tldts`,
 * private suffixes such as `github.io` included), as Chromium decides first-
 * and third-party requests.
 *
 * The list is too large for the popup, so `siteOf` (`dnr-match.ts`) uses it
 * only where a page or the background calls `usePublicSuffixes()`.
 */
import { getDomain } from 'tldts';
import { useRegistrableDomains } from './dnr-match';

const options = (allowPrivateDomains: boolean) => ({ allowPrivateDomains, extractHostname: false, validateHostname: false });
const WITH_SHARED_HOSTING = options(true);
const OFFICIAL_ONLY = options(false);

export function usePublicSuffixes(): void {
  useRegistrableDomains((host, sharedHosting) => getDomain(host, sharedHosting ? WITH_SHARED_HOSTING : OFFICIAL_ONLY));
}
