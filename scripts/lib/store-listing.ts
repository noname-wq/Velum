/**
 * Store listing texts (`store/listing.<name>.md`) and which English text each
 * translation was made from.
 *
 * `store/translations.json` keeps, for every translation, a fingerprint of each
 * English line at the time it was translated, and of the translated line. An
 * English line whose fingerprint is not there has changed since, so its
 * translation is out of date: `tests/store.test.ts` fails and names the line,
 * `npm run store:translated -- <name>` records that it was translated again.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { LOCALES } from '../../src/i18n';

const ROOT = path.resolve(import.meta.dirname, '../..');
export const RECORD_FILE = path.join(ROOT, 'store/translations.json');

/** Every translated listing with the interface language whose words it uses; Spanish has a listing per country. */
export const TRANSLATIONS: ReadonlyMap<string, string> = new Map([
  ...LOCALES.filter((locale) => locale !== 'en').map((locale): [string, string] => [locale, locale]),
  ['es-AR', 'es'],
  ['es-CL', 'es'],
  ['es-MX', 'es'],
]);

export interface Listing {
  /** The short description, `extDescription` of the interface language. */
  summary: string;
  description: string;
  captions: { file: string; caption: string }[];
  /** Every text of the listing, line by line; a translation has the same lines in the same order. */
  lines: string[];
}

export function readMessages(locale: string): Record<string, { message: string }> {
  return JSON.parse(readFileSync(path.join(ROOT, `public/_locales/${locale.replace('-', '_')}/messages.json`), 'utf8'));
}

export function readListing(name: string): Listing {
  const text = readFileSync(path.join(ROOT, `store/listing.${name}.md`), 'utf8');
  const summary = readMessages(TRANSLATIONS.get(name) ?? name).extDescription!.message;
  const description = /## Description\n\n```text\n(.*?)\n```/s.exec(text)?.[1] ?? '';
  const captions = [...text.matchAll(/^\| `(screenshot-[^`]+)` \| (.+) \|$/gm)].map(([, file, caption]) => ({ file: file!, caption: caption! }));
  const lines = [summary, ...description.split('\n').filter(Boolean), ...captions.map((c) => c.caption)];
  return { summary, description, captions, lines };
}

/** What a translation was made from: fingerprints of the English lines and of its own, in order. */
export interface TranslationRecord {
  english: string;
  translation: string;
}
export type TranslationRecords = Record<string, TranslationRecord>;

export const readRecords = (): TranslationRecords => JSON.parse(readFileSync(RECORD_FILE, 'utf8'));

const fingerprint = (line: string) => createHash('sha256').update(line).digest('hex').slice(0, 8);
const fingerprints = (lines: readonly string[]) => lines.map(fingerprint).join(' ');

export const recordOf = (english: readonly string[], translation: readonly string[]): TranslationRecord => ({
  english: fingerprints(english),
  translation: fingerprints(translation),
});

/**
 * Indexes of the English lines that were added or changed after the translation
 * was made, or, when there are none, of those that moved. Removed lines need no
 * translation; the comparison of line counts finds the ones a translation still has.
 */
export function outdatedLines(record: TranslationRecord | undefined, english: readonly string[]): number[] {
  const now = english.map(fingerprint);
  const then = record?.english.split(' ') ?? [];
  const known = new Set(then);
  const changed = now.flatMap((print, i) => (known.has(print) ? [] : [i]));
  if (changed.length) return changed;
  const kept = then.filter((print) => now.includes(print));
  return now.flatMap((print, i) => (kept[i] === print ? [] : [i]));
}

/**
 * Those of the outdated lines that nobody touched in the translation: they read as
 * before the English line changed or, where it only moved, still stand in the old place.
 */
export function untouchedLines(
  record: TranslationRecord | undefined,
  english: readonly string[],
  translation: readonly string[],
): number[] {
  const known = new Set(record?.english.split(' '));
  const before = record?.translation.split(' ') ?? [];
  return outdatedLines(record, english).filter((i) => {
    const print = fingerprint(translation[i]!);
    return known.has(fingerprint(english[i]!)) ? before[i] === print : before.includes(print);
  });
}
