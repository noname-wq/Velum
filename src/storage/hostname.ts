/** A hostname as `URL.hostname` gives it: lower case, no port, IPv6 in brackets. */
export function isHostname(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    v.length > 0 &&
    v.length <= 253 &&
    (/^[a-z0-9_-]+(\.[a-z0-9_-]+)*\.?$/.test(v) || /^\[[0-9a-f:.]+\]$/.test(v))
  );
}
