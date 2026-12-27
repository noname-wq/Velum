import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import en from '../public/_locales/en/messages.json';
import uk from '../public/_locales/uk/messages.json';
import {
  errorMessage,
  fmt,
  isText,
  LANGUAGE_PREFS,
  LOCALE_NAMES,
  LOCALES,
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

/** Every language's file, read from its folder (`pt-BR` is `pt_BR` there). */
const FILES: Record<string, MessageFile> = Object.fromEntries(
  LOCALES.map((l) => [l, JSON.parse(readFileSync(`public/_locales/${l.replace('-', '_')}/messages.json`, 'utf8')) as MessageFile]),
);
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
  it('exist for exactly the languages Velum offers', () => {
    expect(readdirSync('public/_locales').sort()).toEqual(LOCALES.map((l) => l.replace('-', '_')).sort());
    expect(Object.keys(LOCALE_NAMES).sort()).toEqual([...LOCALES].sort());
    expect(LANGUAGE_PREFS).toEqual(['auto', ...LOCALES]);
  });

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
    for (const [locale, file] of Object.entries(FILES)) {
      const bases = new Set(Object.keys(file).map(base));
      expect([...enBases].filter((k) => !bases.has(k)), locale).toEqual([]);
      expect([...bases].filter((k) => !enBases.has(k)), locale).toEqual([]);
      for (const [key, { message }] of Object.entries(file)) {
        const own = (en as MessageFile)[key] ?? (en as MessageFile)[`${base(key)}_other`]!;
        const want = slots(own.message);
        // A singular form may spell the number out (“a script error”).
        const got = slots(message);
        if (PLURAL.test(key)) expect(got.filter((s) => s !== 'count'), `${locale}: ${key}`).toEqual(want.filter((s) => s !== 'count'));
        else expect(got, `${locale}: ${key}`).toEqual(want);
      }
    }
  });

  it('keep filters, code and names as they are', () => {
    // What a filter author types or a page shows must not be translated along with the sentence around it.
    const literal = /Velum|uBlock Origin|AdGuard|EasyList|Firefox|Cloudflare|(?:https?:\/\/|example\.(?:com|org)|##|#[@$%?]|\|\||@@|::?(?:style|remove)\(|\$document)[^\s\u3000-\uffef]*[\w)^(]/g;
    for (const [locale, file] of Object.entries(FILES)) {
      for (const [key, { message }] of Object.entries(file)) {
        const own = (en as MessageFile)[key];
        if (!own || PLURAL.test(key)) continue;
        for (const [text] of own.message.matchAll(literal)) {
          // “Velum” may be left to the context; the rest may not.
          if (text !== 'Velum') expect(message, `${locale}: ${key}`).toContain(text);
        }
      }
    }
  });

  it('keep French punctuation on the line of its word', () => {
    const fr = JSON.parse(readFileSync('public/_locales/fr/messages.json', 'utf8')) as MessageFile;
    const breakable = Object.entries(fr).filter(([, { message }]) => / [:;!?»]|« /.test(message));
    expect(breakable.map(([key]) => key)).toEqual([]);
  });

  it('are what the questions to native speakers ask about', () => {
    const questions = JSON.parse(readFileSync('scripts/translation-questions.json', 'utf8')) as Record<string, Record<string, string>>;
    const { '*': all, ...own } = questions;
    expect(Object.keys(own).filter((l) => !(LOCALES as readonly string[]).includes(l))).toEqual([]);
    expect([all!, ...Object.values(own)].flatMap((q) => Object.keys(q)).filter((key) => !(key in en))).toEqual([]);
  });

  it('give plurals every form the language needs', () => {
    for (const [locale, file] of Object.entries(FILES)) {
      const { pluralCategories } = new Intl.PluralRules(locale).resolvedOptions();
      // French, Spanish and Portuguese use “many” for whole millions only; `_other` serves them.
      const forms = pluralCategories.filter((f) => f !== 'many' || pluralCategories.includes('few'));
      for (const key of Object.keys(en).filter((k) => k.endsWith('_other')).map(base))
        expect(Object.keys(file).filter((k) => base(k) === key && PLURAL.test(k)).sort(), `${locale}: ${key}`).toEqual(forms.map((f) => `${key}_${f}`).sort());
    }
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
    expect(resolveLocale('auto', ['de-DE', 'uk'])).toBe('de');
    expect(resolveLocale('auto', ['pl', 'uk'])).toBe('uk');
    expect(resolveLocale(undefined, ['pl'])).toBe('en');
  });

  it('serves regions with one translation, but not Traditional Chinese readers with Simplified', () => {
    expect(resolveLocale('auto', ['es-419'])).toBe('es');
    expect(resolveLocale('auto', ['pt-PT'])).toBe('pt-BR');
    expect(resolveLocale('auto', ['zh'])).toBe('zh-CN');
    expect(resolveLocale('auto', ['zh-Hans-HK'])).toBe('zh-CN');
    expect(resolveLocale('auto', ['zh-TW', 'ja'])).toBe('ja');
    expect(resolveLocale('auto', ['zh-Hant-HK'])).toBe('en');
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

  it('serves languages without a singular form, and millions in French', () => {
    setMessages('ja', FILES.ja!, en);
    expect(tp('n_filters', 1)).toBe('1 件のフィルター');
    setMessages('fr', FILES.fr!, en);
    expect(tp('n_filters', 0)).toBe('0 filtre');
    expect(tp('n_filters', 1_000_000)).toMatch(/filtres$/);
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
