/**
 * Subscription addresses, on their own so the popup (through the managed
 * policy's validator) does not load the whole filter model.
 */

/** Most subscriptions a user (and, separately, an organisation's policy) may have. */
export const MAX_SUBSCRIPTIONS = 20;

/** A subscription address Velum may download: http(s) only, no credentials. */
export function subscriptionUrl(raw: string): URL | null {
  try {
    const url = new URL(raw.trim());
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null;
    url.hash = '';
    return url;
  } catch {
    return null;
  }
}
