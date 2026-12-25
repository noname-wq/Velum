/**
 * Hidden page that compiles the user's filters for the background, which
 * cannot hold the DNR converter: an offscreen document on Chromium, a frame of
 * the background page on Firefox. Opened for one batch of work and closed
 * again (see `refreshUserFilters` in `src/engine/user-filters.ts`).
 * Offscreen documents reach only `runtime` messaging: the results go back to
 * the background, which stores them.
 */
import { browser } from 'wxt/browser';
import { compileFilters, compileSubscription } from '@/src/engine/user-filters-compile';
import { textOf } from '@/src/i18n';
import { isCompileMessage, type CompileResult } from '@/src/engine/user-filters-core';

// The converter checks regular expressions with the DNR API, which this
// document cannot reach; the background checks them before installing rules.
const chromeApi = (globalThis as { chrome?: Record<string, unknown> }).chrome;
if (chromeApi && !chromeApi.declarativeNetRequest) {
  chromeApi.declarativeNetRequest = {
    isRegexSupported: (_options: unknown, callback: (result: { isSupported: boolean }) => void) => callback({ isSupported: true }),
  };
}

browser.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
  if (!isCompileMessage(msg) || sender.id !== browser.runtime.id) return;
  void (async () => {
    const results: CompileResult[] = [];
    for (const job of msg.jobs) {
      try {
        const data =
          job.url !== undefined
            ? await compileSubscription(job.url)
            : await compileFilters(job.text ?? '', { trusted: job.trusted });
        results.push({ id: job.id, data });
      } catch (err) {
        results.push({ id: job.id, error: (err as Error).message, errorText: textOf(err) });
      }
    }
    sendResponse({ results });
  })();
  return true;
});
