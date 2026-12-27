/**
 * Writes a sheet per language for a native speaker to check, as CSV for any spreadsheet program:
 * every interface text and store text beside its English, with questions about doubtful ones.
 *
 *   npm run i18n:sheets            every language but English and Ukrainian
 *   npm run i18n:sheets -- de fr   some
 *
 * The sheets go to `translation-review/` (not in the repository). The questions are kept in
 * `scripts/translation-questions.json`: “*” for every language, then per language. Remove a
 * question once a native speaker has answered it.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { LOCALE_NAMES, LOCALES } from '../src/i18n';
import { readListing, readMessages, TRANSLATIONS } from './lib/store-listing';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'translation-review');
/** Written or checked by a native speaker. */
const REVIEWED = ['en', 'uk'];

type Questions = Record<string, Record<string, string>>;
const questions = JSON.parse(readFileSync(path.join(import.meta.dirname, 'translation-questions.json'), 'utf8')) as Questions;

const asked = process.argv.slice(2);
const languages = asked.length ? asked : LOCALES.filter((l) => !REVIEWED.includes(l));
const unknown = languages.filter((l) => !LOCALES.some((known) => known === l && l !== 'en'));
if (unknown.length) {
  console.error(`Unknown: ${unknown.join(', ')}. The languages are ${LOCALES.filter((l) => l !== 'en').join(', ')}.`);
  process.exit(1);
}

/** A cell that spreadsheet programs show as text, never as a formula. */
const cell = (text: string) => `"${(/^[=+\-@\t]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;

mkdirSync(OUT, { recursive: true });
const english = readMessages('en');
for (const language of languages) {
  const messages = readMessages(language);
  const rows: string[][] = [];
  for (const [key, { message }] of Object.entries(messages)) {
    const base = key.replace(/_(?:one|few|many)$/, '_other');
    const source = (english[key] ?? english[base])?.message ?? '';
    rows.push([key, source, message, [questions['*']?.[key], questions[language]?.[key]].filter(Boolean).join(' — ')]);
  }
  // Doubtful texts first: a reviewer with ten minutes should spend them there.
  rows.sort((a, b) => Number(!a[3]) - Number(!b[3]));
  for (const name of [...TRANSLATIONS].filter(([, locale]) => locale === language).map(([n]) => n)) {
    const lines = readListing(name).lines;
    // The first line is `extDescription`, already among the messages.
    readListing('en').lines.forEach((line, i) => i && rows.push([`store/${name}:${i}`, line, lines[i] ?? '', '']));
  }
  const table = [['Key', 'English', LOCALE_NAMES[language as keyof typeof LOCALE_NAMES], 'Question', 'Correction', 'Comment'], ...rows.map((r) => [...r, '', ''])];
  // The mark at the start makes Excel read the file as UTF-8.
  writeFileSync(path.join(OUT, `velum-${language}.csv`), `\ufeff${table.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`);
  console.log(`translation-review/velum-${language}.csv: ${rows.length} texts, ${rows.filter((r) => r[3]).length} with a question`);
}
