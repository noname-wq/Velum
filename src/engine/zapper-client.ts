/** Starts the element zapper (`entrypoints/zapper.ts`) in a tab's top frame, from the popup or a quick action. */
import { browser } from 'wxt/browser';
import { isExtension } from '../platform/ext';
import { locale, messagesWithPrefix } from '../i18n';

export interface ZapperText {
  locale: string;
  messages: Record<string, string>;
}

/** From the popup, in the interface language it already shows. */
export async function startZapper(tabId: number | null): Promise<boolean> {
  if (!isExtension || tabId === null) return false;
  return injectZapper(tabId, { locale: locale(), messages: messagesWithPrefix('zapper_') });
}

export async function injectZapper(tabId: number, zapperText: ZapperText): Promise<boolean> {
  try {
    const target = { tabId, frameIds: [0] };
    // The zapper's text in the interface language, set in its isolated world first (pages cannot see it).
    await browser.scripting.executeScript({
      target,
      func: (text: ZapperText) => {
        (globalThis as { __velumZapperText?: unknown }).__velumZapperText = text;
      },
      args: [zapperText],
    });
    await browser.scripting.executeScript({ target, files: ['/zapper.js'] });
    return true;
  } catch {
    return false; // restricted page (store, browser pages)
  }
}
