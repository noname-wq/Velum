/**
 * Interface language: English and Ukrainian.
 *
 * Messages live in `public/_locales/<locale>/messages.json` (the WebExtension
 * format, so the manifest can use `__MSG_extName__`), but Velum reads them
 * itself instead of through `browser.i18n.getMessage`: the user can pick a
 * language other than the browser's (`settings.language`), and Ukrainian needs
 * plural forms.
 *
 * - `{name}` in a message is replaced by `vars.name` (numbers are formatted for
 *   the language). Never write `$word$`: the browser reads it as a placeholder.
 * - Plurals are separate keys, `<key>_one`, `_few`, `_many`, `_other`, chosen
 *   with `Intl.PluralRules`; `tp(key, n)` passes `n` as `{count}`. English needs
 *   only `_one` and `_other`; a missing form falls back to `_other`.
 * - Pages call `initI18n` before mounting; `t` is synchronous afterwards. A
 *   missing message falls back to English, then to the key itself.
 */
import { browser } from 'wxt/browser';
import type EN from '../../public/_locales/en/messages.json';

export const LOCALES = ['en', 'uk'] as const;
export type Locale = (typeof LOCALES)[number];
export type LanguagePref = 'auto' | Locale;
export const LANGUAGE_PREFS: readonly LanguagePref[] = ['auto', ...LOCALES];
/** Each language named in itself, for the language switch. */
export const LOCALE_NAMES: Record<Locale, string> = { en: 'English', uk: 'Українська' };

export type MessageKey = keyof typeof EN & string;
type PluralBase<K> = K extends `${infer B}_other` ? B : never;
export type PluralKey = PluralBase<MessageKey>;
export type Vars = Record<string, string | number>;

/** The file format of `messages.json`. */
export type MessageFile = Record<string, { message: string; description?: string }>;

const PLURAL_FORMS = ['zero', 'one', 'two', 'few', 'many', 'other'] as const;

let current: Locale = 'en';
let messages: Record<string, string> = {};
let fallback: Record<string, string> = {};
let rules = new Intl.PluralRules('en');

const flatten = (file: MessageFile) => Object.fromEntries(Object.entries(file).map(([k, v]) => [k, v.message]));

/** The language to show for a preference, given the browser's languages (most preferred first). */
export function resolveLocale(pref: LanguagePref | undefined, languages: readonly string[]): Locale {
  if (pref && pref !== 'auto') return pref;
  for (const lang of languages) {
    const base = lang.toLowerCase().split('-')[0];
    if ((LOCALES as readonly string[]).includes(base!)) return base as Locale;
  }
  return 'en';
}

function browserLanguages(): string[] {
  const ui = (globalThis as { chrome?: { i18n?: { getUILanguage?: () => string } } }).chrome?.i18n?.getUILanguage?.();
  return [...(ui ? [ui] : []), ...(typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language])];
}

async function load(locale: Locale): Promise<Record<string, string>> {
  const path = `/_locales/${locale}/messages.json`;
  const isExt = Boolean((globalThis as { chrome?: { runtime?: { id?: string } } }).chrome?.runtime?.id);
  try {
    // Outside the extension (design preview) the build folder is served as the site root.
    const res = await fetch(isExt ? browser.runtime.getURL(path as '/') : path);
    return flatten((await res.json()) as MessageFile);
  } catch {
    return {};
  }
}

/** Installs messages directly (tests, and pages handed messages by another page). */
export function setMessages(locale: Locale, own: MessageFile | Record<string, string>, english?: MessageFile | Record<string, string>): void {
  const flat = (m: MessageFile | Record<string, string>) =>
    Object.fromEntries(Object.entries(m).map(([k, v]) => [k, typeof v === 'string' ? v : v.message]));
  current = locale;
  messages = flat(own);
  fallback = english ? flat(english) : locale === 'en' ? messages : {};
  rules = new Intl.PluralRules(locale);
  if (typeof document !== 'undefined') document.documentElement.lang = locale;
}

/** Loads the messages for the user's preference; call before showing anything. */
export async function initI18n(pref?: LanguagePref): Promise<Locale> {
  const locale = resolveLocale(pref, browserLanguages());
  const [own, english] = await Promise.all([load(locale), locale === 'en' ? null : load('en')]);
  setMessages(locale, own, english ?? undefined);
  return locale;
}

export const locale = (): Locale => current;

/** A number formatted for the interface language. */
export const fmt = (n: number): string => n.toLocaleString(current);

function interpolate(text: string, vars?: Vars): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const v = vars[name];
    return v === undefined ? whole : typeof v === 'number' ? fmt(v) : v;
  });
}

function raw(key: string): string {
  return messages[key] ?? fallback[key] ?? key;
}

/** The message for `key` in the interface language. */
export function t(key: MessageKey, vars?: Vars): string {
  return interpolate(raw(key), vars);
}

/** The plural form of `key` for `n`, with `n` as `{count}`. */
export function tp(key: PluralKey, n: number, vars?: Vars): string {
  const form = rules.select(n);
  const own = `${key}_${form}`;
  const text =
    messages[own] ?? messages[`${key}_other`] ??
    fallback[`${key}_${new Intl.PluralRules('en').select(n)}`] ?? fallback[`${key}_other`] ?? key;
  return interpolate(text, { count: n, ...vars });
}

/**
 * A message split around its `{name}` slots, for markup around values:
 * even indexes are text, odd indexes are variable names.
 */
export function tParts(key: MessageKey): string[] {
  return raw(key).split(/\{(\w+)\}/);
}

/** All messages whose key starts with `prefix`, resolved (to hand to a content script). */
export function messagesWithPrefix(prefix: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of new Set([...Object.keys(fallback), ...Object.keys(messages)]))
    if (k.startsWith(prefix)) out[k] = raw(k);
  return out;
}

/** Fills elements marked with a `data-i18n` key (text) in static pages. */
export function translateDocument(root: ParentNode = document): void {
  for (const el of root.querySelectorAll<HTMLElement>('[data-i18n]')) el.textContent = t(el.dataset.i18n as MessageKey);
}

export { PLURAL_FORMS };
