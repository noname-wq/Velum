/** Starts the element zapper (`entrypoints/zapper.ts`) in a tab's top frame, from the popup. */
import { browser } from 'wxt/browser';
import { isExtension } from '../platform/ext';
import { locale, messagesWithPrefix } from '../i18n';

export async function startZapper(tabId: number | null): Promise<boolean> {
  if (!isExtension || tabId === null) return false;
  try {
    const target = { tabId, frameIds: [0] };
    // The zapper's text in the interface language, set in its isolated world first (pages cannot see it).
    await browser.scripting.executeScript({
      target,
      func: (text: { locale: string; messages: Record<string, string> }) => {
        (globalThis as { __velumZapperText?: unknown }).__velumZapperText = text;
      },
      args: [{ locale: locale(), messages: messagesWithPrefix('zapper_') }],
    });
    await browser.scripting.executeScript({ target, files: ['/zapper.js'] });
    return true;
  } catch {
    return false; // restricted page (store, browser pages)
  }
}
