/**
 * Keeps track of which English text each store listing was translated from
 * (`store/translations.json`, checked by `tests/store.test.ts`).
 *
 *   npm run store:translated                   lists the translations that are out of date
 *   npm run store:translated -- de fr          records that these were brought up to date
 *   npm run store:translated -- de --unchanged  … although some lines did not need a new wording
 *
 * There is no way to record every language at once: each is named by whoever translated it.
 */
import { writeFileSync } from 'node:fs';
import { outdatedLines, readListing, readRecords, RECORD_FILE, recordOf, TRANSLATIONS, untouchedLines } from './lib/store-listing';

const args = process.argv.slice(2);
const unchangedIsFine = args.includes('--unchanged');
const names = args.filter((arg) => arg !== '--unchanged');

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const unknown = names.filter((name) => !TRANSLATIONS.has(name));
if (unknown.length) fail(`Unknown: ${unknown.join(', ')}. The translations are ${[...TRANSLATIONS.keys()].join(', ')}.`);

const english = readListing('en').lines;
const records = readRecords();

if (!names.length) {
  let outdated = 0;
  for (const name of TRANSLATIONS.keys()) {
    const lines = outdatedLines(records[name], english);
    if (!lines.length) continue;
    outdated++;
    console.log(`\nstore/listing.${name}.md is out of date. Changed in English:`);
    for (const i of lines) console.log(`  ${english[i]}`);
  }
  if (outdated) process.exit(1);
  console.log('Every translation was made from the current English listing.');
}

for (const name of names) {
  const { lines } = readListing(name);
  if (lines.length !== english.length)
    fail(`store/listing.${name}.md has ${lines.length} lines of text, the English listing ${english.length}. Nothing recorded for it.`);
  const outdated = outdatedLines(records[name], english);
  const untouched = untouchedLines(records[name], english, lines);
  if (untouched.length && !unchangedIsFine) {
    console.error(`${name}: these lines changed in English, but their translation did not:`);
    for (const i of untouched) console.error(`\n  ${english[i]}\n  ${lines[i]}`);
    fail('\nTranslate them again, or add --unchanged if the translation still says the same. Nothing recorded for it.');
  }
  records[name] = recordOf(english, lines);
  const sorted = Object.fromEntries([...TRANSLATIONS.keys()].flatMap((key) => (records[key] ? [[key, records[key]]] : [])));
  writeFileSync(RECORD_FILE, `${JSON.stringify(sorted, null, 2)}\n`);
  console.log(`${name}: recorded, ${outdated.length} ${outdated.length === 1 ? 'line' : 'lines'} translated again.`);
}
