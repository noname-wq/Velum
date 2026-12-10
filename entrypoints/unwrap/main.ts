/**
 * Link unwrapping: the page a tracking-redirector navigation is sent to by
 * the rules in `src/engine/privacy.ts`. The redirector URL arrives in the
 * fragment; the page replaces itself with the destination, so neither the
 * redirector nor this page stays in the tab's history. When the destination
 * cannot be found, “Go back” leaves and “Continue anyway” asks the background
 * to let this address through once in this tab, then opens it.
 */
import '@/src/ui/app.css';
import { browser } from 'wxt/browser';
import { applyTheme, getSettings } from '@/src/storage/settings';
import { isExtension } from '@/src/platform/ext';
import { initI18n, t, translateDocument } from '@/src/i18n';
import { unwrapTarget, type UnwrapMessage } from '@/src/engine/unwrap';

const $ = (id: string) => document.getElementById(id)!;
const source = location.hash.slice(1);
// Only a top-level navigation is unwrapped; a page cannot use this one in a frame.
const top = window.top === window;
const target = top ? unwrapTarget(source) : null;
if (target) location.replace(target);
else if (top) {
  const settings = await getSettings();
  applyTheme(settings.theme);
  await initI18n(settings.language);
  translateDocument();
  $('source').textContent = source;

  // Opened straight into this tab (a link with `target="_blank"`): there is nowhere to go back to.
  const canGoBack = history.length > 1;
  if (!canGoBack) $('back').textContent = t('page_close_tab');
  $('back').addEventListener('click', () => {
    if (canGoBack) history.back();
    else
      void browser.tabs.getCurrent().then((tab) => {
        if (tab?.id !== undefined) return browser.tabs.remove(tab.id);
      });
  });

  $('proceed').addEventListener('click', async () => {
    const ok = isExtension && (await browser.runtime.sendMessage({ type: 'unwrap:proceed', url: source } satisfies UnwrapMessage));
    if (ok) location.replace(source);
  });
  $('app').hidden = false;
}
