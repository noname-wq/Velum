import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import en from '../public/_locales/en/messages.json';
import uk from '../public/_locales/uk/messages.json';
import {
  errorMessage,
  fmt,
  isText,
  messagesWithPrefix,
  resolveLocale,
  setMessages,
  showText,
  t,
  TextError,
  tp,
  tParts,
  type MessageFile,
} from '../src/i18n';
import { CATALOG, CATEGORY_LABELS } from '../src/lists/catalog';
import { TWEAK_GROUPS, TWEAKS } from '../src/lists/tweaks';
import {
  listDescription,
  listDescriptionKey,
  listGroupKey,
  listGroupName,
  listName,
  listNameKey,
  trackerNote,
  trackerNoteKey,
  tweakDescriptionKey,
  tweakGroupKey,
  tweakTitle,
  tweakTitleKey,
} from '../src/lists/texts';
import { SnapshotError, validateSnapshot } from '../src/storage/backup-core';

const FILES: Record<string, MessageFile> = { en, uk };
const PLURAL = /_(zero|one|two|few|many|other)$/;
const base = (key: string) => key.replace(PLURAL, '');
const slots = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

/** Every source file of the extension's own code. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === 'generated' ? [] : sources(full);
    return /\.(ts|svelte|html)$/.test(name) ? [full] : [];
  });
}
const CODE = [...sources('entrypoints'), ...sources('src')].map((f) => [f, readFileSync(f, 'utf8')] as const);

afterEach(() => setMessages('en', en));

describe('message files', () => {
  it('use keys and text the browser accepts', () => {
    for (const [locale, file] of Object.entries(FILES)) {
      for (const [key, { message }] of Object.entries(file)) {
        expect(key, `${locale}: ${key}`).toMatch(/^[A-Za-z0-9_@]+$/);
        expect(message.trim(), `${locale}: ${key}`).not.toBe('');
        // `$word$` is a placeholder to the browser, which refuses undefined ones.
        expect(message, `${locale}: ${key}`).not.toMatch(/\$\w+\$/);
      }
      expect(file.extDescription!.message.length).toBeLessThanOrEqual(132);
    }
  });

  it('translate every message, with the same slots', () => {
    const enBases = new Set(Object.keys(en).map(base));
    const ukBases = new Set(Object.keys(uk).map(base));
    expect([...enBases].filter((k) => !ukBases.has(k))).toEqual([]);
    expect([...ukBases].filter((k) => !enBases.has(k))).toEqual([]);
    for (const [key, { message }] of Object.entries(uk as MessageFile)) {
      const own = (en as MessageFile)[key] ?? (en as MessageFile)[`${base(key)}_other`]!;
      const want = slots(own.message);
      // A singular form may spell the number out (“a script error”).
      const got = slots(message);
      if (PLURAL.test(key)) expect(got.filter((s) => s !== 'count'), key).toEqual(want.filter((s) => s !== 'count'));
      else expect(got, key).toEqual(want);
    }
  });

  it('give Ukrainian plurals every form it needs', () => {
    for (const key of Object.keys(en).filter((k) => k.endsWith('_other')).map(base))
      for (const form of ['one', 'few', 'many', 'other']) expect((uk as MessageFile)[`${key}_${form}`], `${key}_${form}`).toBeDefined();
  });

  it('cover every key the code asks for', () => {
    const keys = new Set(Object.keys(en));
    const missing: string[] = [];
    for (const [file, text] of CODE) {
      for (const m of text.matchAll(/\bt\(\s*'(\w+)'/g)) if (!keys.has(m[1]!)) missing.push(`${file}: ${m[1]}`);
      for (const m of text.matchAll(/\btp\(\s*'(\w+)'/g)) if (!keys.has(`${m[1]}_other`)) missing.push(`${file}: ${m[1]}`);
      for (const m of text.matchAll(/data-i18n="(\w+)"/g)) if (!keys.has(m[1]!)) missing.push(`${file}: ${m[1]}`);
      for (const m of text.matchAll(/<Message key="(\w+)"/g)) if (!keys.has(m[1]!)) missing.push(`${file}: ${m[1]}`);
    }
    const zapper = readFileSync('entrypoints/zapper.ts', 'utf8');
    for (const m of zapper.matchAll(/\b(?:say|h)\('(\w+)'/g)) if (!keys.has(`zapper_${m[1]}`)) missing.push(`zapper: ${m[1]}`);
    for (const m of zapper.matchAll(/\bplural\('(\w+)'/g)) if (!keys.has(`zapper_${m[1]}_other`)) missing.push(`zapper: ${m[1]}`);
    expect(missing).toEqual([]);
  });
});

describe('t and tp', () => {
  it('picks the language from the setting, then the browser', () => {
    expect(resolveLocale('en', ['uk-UA'])).toBe('en');
    expect(resolveLocale('auto', ['uk-UA', 'en'])).toBe('uk');
    expect(resolveLocale('auto', ['de-DE', 'uk'])).toBe('uk');
    expect(resolveLocale(undefined, ['fr'])).toBe('en');
  });

  it('fills slots and formats numbers for the language', () => {
    expect(t('fix_allow_on', { host: 'example.com' })).toBe('Allow it on example.com');
    expect(tp('fix_requests_blocked', 1)).toBe('1 request blocked');
    expect(tp('fix_requests_blocked', 1204)).toBe('1,204 requests blocked');
    expect(tp('hint_script_errors', 1)).toBe('a script error');
  });

  it('chooses Ukrainian plural forms', () => {
    setMessages('uk', uk, en);
    expect(tp('fix_requests_blocked', 1)).toBe('Заблоковано 1 запит');
    expect(tp('fix_requests_blocked', 3)).toBe('Заблоковано 3 запити');
    expect(tp('fix_requests_blocked', 11)).toBe('Заблоковано 11 запитів');
    expect(tp('fix_requests_blocked', 21)).toBe('Заблоковано 21 запит');
    expect(fmt(12480)).toBe((12480).toLocaleString('uk'));
  });

  it('falls back to English, then to the key', () => {
    setMessages('uk', { done: 'Готово' }, en);
    expect(t('done')).toBe('Готово');
    expect(t('close')).toBe('Close');
    setMessages('uk', {}, {});
    expect(t('close')).toBe('close');
  });

  it('splits a message around its slots for markup', () => {
    expect(tParts('popup_blocked_since')).toEqual(['', 'count', ' blocked since ', 'date', '']);
  });

  it('hands a content script only the messages it asks for', () => {
    const zapper = messagesWithPrefix('zapper_');
    expect(Object.keys(zapper).length).toBeGreaterThan(10);
    expect(Object.keys(zapper).every((k) => k.startsWith('zapper_'))).toBe(true);
  });
});

describe('engine texts', () => {
  const messages = en as MessageFile;

  it('match the English catalogue, which every description and tweak has', () => {
    for (const l of CATALOG) {
      expect(messages[listDescriptionKey(l.id)]?.message, l.id).toBe(l.description);
      const name = messages[listNameKey(l.id)];
      if (name) expect(name.message, l.id).toBe(l.name);
      if (l.report?.note) expect(messages[trackerNoteKey(l.report)]?.message, l.id).toBe(l.report.note);
    }
    for (const tw of TWEAKS) {
      expect(messages[tweakTitleKey(tw.id)]?.message, tw.id).toBe(tw.title);
      expect(messages[tweakDescriptionKey(tw.id)]?.message, tw.id).toBe(tw.description);
    }
    for (const [category, label] of Object.entries(CATEGORY_LABELS)) {
      expect(messages[listGroupKey(category as keyof typeof CATEGORY_LABELS)]?.message, category).toBe(label);
    }
    for (const g of TWEAK_GROUPS) {
      const name = messages[tweakGroupKey(g.id)];
      if (name) expect(name.message, g.id).toBe(g.name);
    }
  });

  it('show the catalogue in the interface language, proper names as written', () => {
    setMessages('uk', uk, en);
    const ukrainian = CATALOG.find((l) => l.id === 'adguard-ukrainian')!;
    expect(listName(ukrainian)).toBe('Українська');
    expect(listDescription(ukrainian)).toBe('Реклама на україномовних сайтах.');
    expect(listName(CATALOG.find((l) => l.id === 'easylist')!)).toBe('EasyList');
    expect(trackerNote(ukrainian.report)).toMatch(/^У формі AdGuard/);
    expect(tweakTitle(TWEAKS.find((tw) => tw.id === 'youtube-comments')!)).toBe('Приховувати коментарі');
    expect(listGroupName('trackers')).toBe('Приватність');
  });

  it('keep errors by key and show them in the language of the moment', () => {
    const err = new TextError('filters_err_status', { status: '404' });
    expect(err.message).toBe('The server answered 404');
    expect(err.text).toEqual({ key: 'filters_err_status', vars: { status: '404' } });
    setMessages('uk', uk, en);
    expect(errorMessage(err)).toBe('Сервер відповів 404');
    expect(errorMessage(new Error('plain'))).toBe('plain');
    expect(showText({ key: 'backup_err_not_backup' })).toBe('Це не резервна копія Velum');
  });

  it('throws validation errors with their key', () => {
    let caught: unknown;
    try {
      validateSnapshot({ format: 'nope' });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(SnapshotError);
    expect(isText((caught as SnapshotError).text)).toBe(true);
  });

  it('accepts only well-formed kept texts', () => {
    expect(isText({ key: 'sync_err_failed', vars: { error: 'x', n: 1 } })).toBe(true);
    expect(isText({ key: 'a b' })).toBe(false);
    expect(isText({ key: 'x', vars: { a: {} } })).toBe(false);
    expect(isText('sync_err_failed')).toBe(false);
  });
});
