import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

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
