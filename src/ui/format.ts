/** Number and time formatting shared by the dashboard pages, in the interface language. */
import { fmt, locale, t } from '@/src/i18n';

export { fmt };

/** “3 hours ago”, “yesterday”: how long ago a time was. */
export function ago(t: number): string {
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  const s = Math.round((t - Date.now()) / 1000);
  if (Math.abs(s) < 60) return rtf.format(0, 'second');
  if (Math.abs(s) < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (Math.abs(s) < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  return rtf.format(Math.round(s / 86400), 'day');
}

const decimals = (n: number, digits: number) =>
  n.toLocaleString(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** “12 MB”, “1.4 GB”, from megabytes. */
export const formatMb = (mb: number): string =>
  mb >= 1024 ? t('unit_gb', { n: decimals(mb / 1024, 1) }) : t('unit_mb', { n: decimals(mb, mb < 10 ? 1 : 0) });
