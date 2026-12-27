import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LOCALES } from '../src/i18n';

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

function listing(locale: string) {
  const text = readFileSync(`store/listing.${locale}.md`, 'utf8');
  const description = /## Description\n\n```text\n(.*?)\n```/s.exec(text)?.[1] ?? '';
  return {
    description,
    // Paragraphs in order, each as its number of bullets.
    shape: description.split('\n\n').map((block) => block.split('\n').filter((line) => line.startsWith('• ')).length),
    urls: description.match(/https:\/\/[\x21-\x7e]+/g),
    captions: [...text.matchAll(/^\| `(screenshot-[^`]+)` \| (.+) \|$/gm)].map(([, file, caption]) => ({ file: file!, caption: caption! })),
  };
}

/** Every translated listing with the interface language whose words it uses; Spanish has a listing per country. */
const TRANSLATIONS: [listing: string, locale: string][] = [
  ...LOCALES.filter((locale) => locale !== 'en').map((locale): [string, string] => [locale, locale]),
  ['es-AR', 'es'],
  ['es-CL', 'es'],
  ['es-MX', 'es'],
];

describe('store listing translations', () => {
  const english = listing('en');

  it('reads the English listing', () => {
    expect(english.shape.filter((n) => n > 0)).toHaveLength(7);
    expect(english.captions).toHaveLength(5);
  });

  for (const [name, locale] of TRANSLATIONS) {
    it(`${name} says the same as the English listing`, () => {
      const translated = listing(name);
      const messages = JSON.parse(readFileSync(`public/_locales/${locale.replace('-', '_')}/messages.json`, 'utf8')) as Record<
        string,
        { message: string }
      >;
      expect(translated.shape).toEqual(english.shape);
      expect(translated.urls).toEqual(english.urls);
      expect(translated.captions.map((c) => c.file)).toEqual(english.captions.map((c) => c.file));
      for (const { caption } of translated.captions) expect(caption.length).toBeLessThanOrEqual(AMO_CAPTION_LIMIT);
      expect(messages.extDescription!.message.length).toBeLessThanOrEqual(AMO_SUMMARY_LIMIT);
      expect(NAMED.map((key) => messages[key]!.message).filter((name) => !translated.description.includes(name))).toEqual([]);
    });
  }
});
