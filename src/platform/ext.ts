/**
 * Thin platform layer.
 *
 * Inside the extension it talks to the real WebExtension APIs. When the UI is
 * opened as a plain web page (design preview via `vite preview` / a static
 * server) it falls back to localStorage and demo data, so the popup and
 * dashboard can be reviewed without loading the extension.
 */
import { browser } from 'wxt/browser';

const maybeChrome = (globalThis as { chrome?: { runtime?: { id?: string } } }).chrome;
export const isExtension: boolean = Boolean(maybeChrome?.runtime?.id);

/**
 * Firefox for Android (the background page and Velum's pages). Pages mark it on
 * `<html data-mobile>` (`markMobile`) for the `mobile:` style variant.
 */
export const isAndroid: boolean = typeof navigator !== 'undefined' && /\bAndroid\b/.test(navigator.userAgent);

/** Lets a page's styles adapt to Android (`mobile:` variant in `src/ui/app.css`). */
export function markMobile(): void {
  if (isAndroid) document.documentElement.dataset.mobile = '';
}

/** `storage.session`: temporary pauses (`src/storage/pauses.ts`). */
export const PAUSES_KEY = 'pauses';

type Listener = (changes: Record<string, unknown>) => void;

/**
 * Keys `kv.watch` reports as changed when the organisation's policy changes:
 * the ones a policy is laid over at read time, and `managed` itself.
 */
const MANAGED_KEYS = ['settings', 'sites', 'lists', 'userFilters', 'managed'];
const previewListeners = new Set<Listener>();

export const kv = {
  async get<T>(key: string, fallback: T): Promise<T> {
    if (isExtension) {
      const res = await browser.storage.local.get(key);
      return (res[key] as T | undefined) ?? fallback;
    }
    const raw = localStorage.getItem(`velum:${key}`);
    return raw ? (JSON.parse(raw) as T) : fallback;
  },

  async set<T>(key: string, value: T): Promise<void> {
    if (isExtension) {
      await browser.storage.local.set({ [key]: value });
      return;
    }
    localStorage.setItem(`velum:${key}`, JSON.stringify(value));
    for (const fn of previewListeners) fn({ [key]: value });
  },

  /** Subscribe to changes; returns an unsubscribe function. */
  watch(fn: Listener): () => void {
    if (isExtension) {
      const handler = (changes: Record<string, { newValue?: unknown }>, area: string) => {
        // A new policy changes what the user's choices read as (`src/storage/managed.ts`
        // drops its cached copy first, from a listener added when it loads).
        if (area === 'managed') {
          fn(Object.fromEntries(MANAGED_KEYS.map((k) => [k, undefined])));
          return;
        }
        // Temporary pauses are laid over the sites when they are read.
        if (area === 'session' && PAUSES_KEY in changes) fn({ sites: undefined });
        if (area !== 'local') return;
        const flat: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(changes)) flat[k] = v.newValue;
        fn(flat);
      };
      browser.storage.onChanged.addListener(handler);
      return () => browser.storage.onChanged.removeListener(handler);
    }
    previewListeners.add(fn);
    return () => previewListeners.delete(fn);
  },
};

export interface ActiveTab {
  id: number | null;
  url: string | null;
  hostname: string | null;
  favIconUrl: string | null;
}

export async function getActiveTab(): Promise<ActiveTab> {
  if (!isExtension) {
    return {
      id: 1,
      url: 'https://news.example.com/world/article',
      hostname: 'news.example.com',
      favIconUrl: null,
    };
  }
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  let hostname: string | null = null;
  try {
    const u = new URL(tab?.url ?? '');
    if (u.protocol === 'http:' || u.protocol === 'https:') hostname = u.hostname;
  } catch {
    /* non-web page */
  }
  return {
    id: tab?.id ?? null,
    url: tab?.url ?? null,
    hostname,
    favIconUrl: tab?.favIconUrl ?? null,
  };
}

export function openDashboard(section = ''): void {
  if (!isExtension) {
    location.href = `dashboard.html${section ? `#/${section}` : ''}`;
    return;
  }
  const url = browser.runtime.getURL(`/dashboard.html${section ? `#/${section}` : ''}`);
  void browser.tabs.create({ url });
  window.close();
}

export async function reloadTab(tabId: number | null): Promise<void> {
  if (isExtension && tabId !== null) await browser.tabs.reload(tabId);
}

export function extensionVersion(): string {
  return isExtension ? browser.runtime.getManifest().version : 'preview';
}

declare const __VELUM_VERSION__: string;

/** "v0.2.0" — from the manifest in the extension, from package.json in the preview. */
export function versionLabel(): string {
  return `v${isExtension ? extensionVersion() : __VELUM_VERSION__}`;
}
