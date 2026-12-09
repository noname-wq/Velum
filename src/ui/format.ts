/** Number and time formatting shared by the dashboard pages. */

export const fmt = (n: number) => n.toLocaleString();

/** “1 rule”, “1,204 rules”. */
export const plural = (n: number, one: string, many: string) => `${fmt(n)} ${n === 1 ? one : many}`;

/** “3 hours ago”, “yesterday”: how long ago a time was. */
export function ago(t: number): string {
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  const s = Math.round((t - Date.now()) / 1000);
  if (Math.abs(s) < 60) return rtf.format(0, 'second');
  if (Math.abs(s) < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (Math.abs(s) < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  return rtf.format(Math.round(s / 86400), 'day');
}
