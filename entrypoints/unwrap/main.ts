/**
 * Link unwrapping: the page a tracking-redirector navigation is sent to by
 * the rules in `src/engine/privacy.ts`. The redirector URL arrives in the
 * fragment; the page replaces itself with the destination, so neither the
 * redirector nor this page stays in the tab's history. When the destination
 * cannot be found, “Go back” leaves and “Continue anyway” asks the background
 * to let this address through once in this tab, then opens it. An address that
 * a list's `$urlskip` filter matched is let through at once instead: such a
 * filter may match addresses that carry no destination.
 */
import '@/src/ui/app.css';
import { browser } from 'wxt/browser';
import { applyTheme, getSettings } from '@/src/storage/settings';
import { isExtension } from '@/src/platform/ext';
import { initI18n, t, translateDocument } from '@/src/i18n';
import { unwrapTarget, type UnwrapMessage } from '@/src/engine/unwrap';
import { parseSkip, skipFile, skipTarget, type SkipFilter } from '@/src/engine/url-skip-core';

const $ = (id: string) => document.getElementById(id)!;
const skip = parseSkip(location.hash.slice(1));
const source = skip?.url ?? location.hash.slice(1);

const skipped = async (rulesetId: string) =>
  skipTarget(source, await fetch(skipFile(rulesetId)).then((r) => r.json() as Promise<SkipFilter[]>, () => []));

/** Opens the redirector itself, once the background lets it through. */
async function proceed(): Promise<boolean> {
  const message: UnwrapMessage = { type: 'unwrap:proceed', url: source, ...(skip ? { rulesetId: skip.rulesetId } : {}) };
  const ok = isExtension && !!(await browser.runtime.sendMessage(message).catch(() => false));
  if (ok) location.replace(source);
  return ok;
}

// Only a top-level navigation is unwrapped; a page cannot use this one in a frame.
const top = window.top === window;
const target = !top ? null : skip ? await skipped(skip.rulesetId) : unwrapTarget(source);
if (target) location.replace(target);
else if (top && !(skip && (await proceed()))) {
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

  $('proceed').addEventListener('click', () => void proceed());
  $('app').hidden = false;
}
