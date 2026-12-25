/**
 * Runs the engine sync once each time the extension starts.
 *
 * Scriptlet registrations last only until the browser quits or the extension
 * is switched off, and switching it back on fires neither `onInstalled` nor
 * `onStartup`. The browser clears `storage.session` on the same occasions, so
 * a missing mark means a fresh start. A background that merely woke up again
 * finds the mark and does nothing.
 */
import { browser } from 'wxt/browser';

/** `storage.session`: set once the engine was synced since the extension started. */
export const STARTED_KEY = 'engineStarted';

export async function syncOnStart(sync: () => Promise<void>): Promise<void> {
  if ((await browser.storage.session.get(STARTED_KEY))[STARTED_KEY]) return;
  await sync();
  // Only after a sync that worked: a failed one is tried again when the background next wakes.
  await browser.storage.session.set({ [STARTED_KEY]: true });
}
