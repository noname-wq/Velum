/** Starts the element zapper (`entrypoints/zapper.ts`) in a tab's top frame, from the popup. */
import { browser } from 'wxt/browser';
import { isExtension } from '../platform/ext';

export async function startZapper(tabId: number | null): Promise<boolean> {
  if (!isExtension || tabId === null) return false;
  try {
    await browser.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['/zapper.js'] });
    return true;
  } catch {
    return false; // restricted page (store, browser pages)
  }
}
