import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { outdatedLines, readListing, readMessages, readRecords, recordOf, TRANSLATIONS, untouchedLines } from '../scripts/lib/store-listing';

// Firefox Add-ons rejects “Notes to Reviewer” longer than 3000 characters, both in the
// submission form and through the API (`.github/workflows/publish.yml`). The form counts
// line breaks as two characters.
const AMO_NOTES_LIMIT = 3000;

describe('store submission texts', () => {
  it('Firefox reviewer notes fit the Add-ons limit', () => {
    const notes = readFileSync('store/firefox-review-notes.md', 'utf8');
    expect(notes.replace(/\r?\n/g, '\r\n').length).toBeLessThanOrEqual(AMO_NOTES_LIMIT);
  });
});

// The caption field of Firefox Add-ons takes at most 280 characters, the summary 250.
const AMO_CAPTION_LIMIT = 280;
const AMO_SUMMARY_LIMIT = 250;

/** Interface texts a listing names; it must use the words the user will find in Velum. */
const NAMED = [
  'fix_title',
  'profile_relaxed',
  'profile_balanced',
  'profile_strict',
  'profile_lockdown',
  'nav_logger',
  'nav_insights',
  'nav_tweaks',
  'my_filters',
  'palette_label',
  'popup_hide_element',
];

/** Paragraphs of a description in order, each as its number of lines and of bullets. */
const shapeOf = (description: string) =>
  description.split('\n\n').map((block) => {
    const lines = block.split('\n');
    return { lines: lines.length, bullets: lines.filter((line) => line.startsWith('• ')).length };
  });
const urlsOf = (description: string) => description.match(/https:\/\/[\x21-\x7e]+/g);

describe('store listing translations', () => {
  const english = readListing('en');
  const records = readRecords();

  it('reads the English listing', () => {
    expect(shapeOf(english.description).filter((block) => block.bullets > 0)).toHaveLength(7);
    expect(english.captions).toHaveLength(5);
    expect(readFileSync('store/listing.en.md', 'utf8')).toContain(`\`\`\`text\n${english.summary}\n\`\`\``);
  });

  for (const [name, locale] of TRANSLATIONS) {
    it(`${name} says the same as the English listing`, () => {
      const translated = readListing(name);
      const messages = readMessages(locale);
      expect(shapeOf(translated.description)).toEqual(shapeOf(english.description));
      expect(urlsOf(translated.description)).toEqual(urlsOf(english.description));
      expect(translated.captions.map((c) => c.file)).toEqual(english.captions.map((c) => c.file));
      for (const { caption } of translated.captions) expect(caption.length).toBeLessThanOrEqual(AMO_CAPTION_LIMIT);
      expect(translated.summary.length).toBeLessThanOrEqual(AMO_SUMMARY_LIMIT);
      expect(NAMED.map((key) => messages[key]!.message).filter((word) => !translated.description.includes(word))).toEqual([]);
    });

    it(`${name} was translated from the current English listing`, () => {
      const outdated = outdatedLines(records[name], english.lines).map((i) => english.lines[i]);
      expect(outdated, `translate these lines again in store/listing.${name}.md, then run: npm run store:translated -- ${name}`).toEqual([]);
    });
  }

  it('records only listings that exist', () => {
    expect(Object.keys(records).filter((name) => !TRANSLATIONS.has(name))).toEqual([]);
  });
});

describe('out-of-date translations', () => {
  const english = ['Fast.', 'Private.', 'Free.'];
  const german = ['Schnell.', 'Privat.', 'Kostenlos.'];
  const record = recordOf(english, german);

  it('are none while the English text stays the same', () => {
    expect(outdatedLines(record, english)).toEqual([]);
  });

  it('are the lines that changed, were added or were never translated', () => {
    expect(outdatedLines(record, ['Fast.', 'Very private.', 'Free.'])).toEqual([1]);
    expect(outdatedLines(record, ['Fast.', 'Open source.', 'Private.', 'Free.'])).toEqual([1]);
    expect(outdatedLines(undefined, english)).toEqual([0, 1, 2]);
  });

  it('are the lines that moved, but not those around a removed one', () => {
    expect(outdatedLines(record, ['Private.', 'Fast.', 'Free.'])).toEqual([0, 1]);
    expect(outdatedLines(record, ['Fast.', 'Free.'])).toEqual([]);
  });

  it('cannot be recorded as translated while they read as before', () => {
    const changed = ['Fast.', 'Very private.', 'Free.'];
    expect(untouchedLines(record, changed, german)).toEqual([1]);
    expect(untouchedLines(record, changed, ['Schnell.', 'Sehr privat.', 'Kostenlos.'])).toEqual([]);
    const moved = ['Private.', 'Fast.', 'Free.'];
    expect(untouchedLines(record, moved, german)).toEqual([0, 1]);
    expect(untouchedLines(record, moved, ['Privat.', 'Schnell.', 'Kostenlos.'])).toEqual([]);
  });
});
