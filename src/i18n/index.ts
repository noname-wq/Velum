/**
 * Interface language: the one the user picks, or the browser's.
 *
 * Messages live in `public/_locales/<locale>/messages.json` (the WebExtension
 * format, with `_` in folder names: `pt_BR` holds `pt-BR`, so the manifest can use `__MSG_extName__`), but Velum reads them
 * itself instead of through `browser.i18n.getMessage`: the user can pick a
 * language other than the browser's (`settings.language`), and Ukrainian needs
 * plural forms.
 *
 * - `{name}` in a message is replaced by `vars.name` (numbers are formatted for
 *   the language). Never write `$word$`: the browser reads it as a placeholder.
 * - Plurals are separate keys, `<key>_one`, `_few`, `_many`, `_other`, chosen
 *   with `Intl.PluralRules`; `tp(key, n)` passes `n` as `{count}`. English needs
 *   only `_one` and `_other`, Japanese and Chinese only `_other`; a missing form
 *   falls back to `_other`.
 * - Pages call `initI18n` before mounting; `t` is synchronous afterwards. A
 *   missing message falls back to English, then to the key itself.
 */
import { browser } from 'wxt/browser';
import type EN from '../../public/_locales/en/messages.json';

/** Languages Velum speaks, in the order the language list shows them (by their own names). */
export const LOCALES = ['de', 'en', 'es', 'fr', 'nl', 'pt-BR', 'tr', 'uk', 'ja', 'zh-CN'] as const;
export type Locale = (typeof LOCALES)[number];
export type LanguagePref = 'auto' | Locale;
export const LANGUAGE_PREFS: readonly LanguagePref[] = ['auto', ...LOCALES];
/** Each language named in itself, for the language list. */
export const LOCALE_NAMES: Record<Locale, string> = {
  de: 'Deutsch',
  en: 'English',
  es: 'Español',
  fr: 'Français',
  nl: 'Nederlands',
  'pt-BR': 'Português (Brasil)',
  tr: 'Türkçe',
  uk: 'Українська',
  ja: '日本語',
  'zh-CN': '简体中文',
};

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

/**
 * The language that serves a browser's language tag. Regions share one
 * translation (Brazilian Portuguese for `pt-PT`), except Traditional Chinese:
 * its readers get the next language they prefer, not Simplified Chinese.
 */
function localeFor(tag: string): Locale | undefined {
  const lower = tag.toLowerCase();
  const base = lower.split('-')[0]!;
  if (base === 'zh' && !lower.includes('-hans') && /-(hant|tw|hk|mo)\b/.test(lower)) return undefined;
  return LOCALES.find((l) => l.split('-')[0] === base);
}

/** The language to show for a preference, given the browser's languages (most preferred first). */
export function resolveLocale(pref: LanguagePref | undefined, languages: readonly string[]): Locale {
  if (pref && pref !== 'auto') return pref;
  for (const lang of languages) {
    const found = localeFor(lang);
    if (found) return found;
  }
  return 'en';
}

function browserLanguages(): string[] {
  const ui = (globalThis as { chrome?: { i18n?: { getUILanguage?: () => string } } }).chrome?.i18n?.getUILanguage?.();
  return [...(ui ? [ui] : []), ...(typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language])];
}

async function load(locale: Locale): Promise<Record<string, string>> {
  const path = `/_locales/${locale.replace('-', '_')}/messages.json`;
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

/**
 * Messages for a preference, without installing them. The background uses this
 * for the menu and the zapper: what it stores (`TextError.message`) stays English.
 */
export async function readMessages(pref?: LanguagePref): Promise<{ locale: Locale; messages: Record<string, string> }> {
  const locale = resolveLocale(pref, browserLanguages());
  const [own, english] = await Promise.all([load(locale), locale === 'en' ? {} : load('en')]);
  return { locale, messages: { ...english, ...own } };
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

/** Whether a message exists for `key` (in the interface language or English). */
export const hasMessage = (key: string): boolean => key in messages || key in fallback;

/** The message for a key built at run time (catalogue ids), or `otherwise` when there is none. */
export function tOr(key: string, otherwise: string, vars?: Vars): string {
  return hasMessage(key) ? interpolate(raw(key), vars) : otherwise;
}

// ── Texts kept for later ────────────────────────────────────────────────────

/**
 * A message by key, kept instead of its text where the text is shown later or
 * elsewhere: errors and lint problems stored by the background or the
 * offscreen document (which load no messages), and errors thrown by engine
 * code. The page that shows it renders it in the language of that moment.
 */
export interface Text {
  key: MessageKey;
  vars?: Record<string, string | number>;
}

/** Shape check for a `Text` read from storage or another context. */
export function isText(v: unknown): v is Text {
  if (typeof v !== 'object' || v === null) return false;
  const { key, vars } = v as { key?: unknown; vars?: unknown };
  return (
    typeof key === 'string' &&
    /^\w+$/.test(key) &&
    (vars === undefined ||
      (typeof vars === 'object' && vars !== null && Object.values(vars).every((x) => typeof x === 'string' || typeof x === 'number')))
  );
}

/** A kept text in the interface language. */
export const showText = (text: Text): string => t(text.key, text.vars);

/**
 * An error with a message from the message files. `message` is rendered when
 * it is thrown (English in tests and at build time); `text` renders it again
 * in the language of the page that shows it.
 */
export class TextError extends Error {
  readonly text: Text;
  constructor(key: MessageKey, vars?: Text['vars']) {
    super(t(key, vars));
    this.text = vars ? { key, vars } : { key };
  }
}

/** The `Text` of an error, if it has one. */
export const textOf = (err: unknown): Text | undefined => (err instanceof TextError ? err.text : undefined);

/** What to show for an error: its kept text in the interface language, else its message. */
export const errorMessage = (err: unknown): string =>
  err instanceof TextError ? showText(err.text) : err instanceof Error ? err.message : String(err);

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
