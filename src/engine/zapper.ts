/**
 * Element zapper: the background side.
 *
 * The picker content script (`entrypoints/zapper.ts`) sends `zap:add` and
 * `zap:remove`; the selector is stored under the page's host in
 * `SiteSettings.hide` and applied to (or lifted from) the page at once as a
 * USER-origin stylesheet. On later visits `injectUserHiding` applies the
 * stored rules on navigation commit.
 */
import { browser } from 'wxt/browser';
import { getSites, updateSite, userHidingFor } from '../storage/settings';
import { injectionTarget, type FrameTarget } from './cosmetic';
import { hidingCss, isSafeSelector, MAX_RULES_PER_SITE } from './zapper-core';

export interface ZapMessage {
  type: 'zap:add' | 'zap:remove';
  selector: string;
}

const isZapMessage = (m: unknown): m is ZapMessage => {
  const t = (m as Partial<ZapMessage> | null)?.type;
  return (t === 'zap:add' || t === 'zap:remove') && isSafeSelector((m as ZapMessage).selector);
};

function hostnameOf(url: string | undefined): string | null {
  try {
    const u = new URL(url ?? '');
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname : null;
  } catch {
    return null;
  }
}

/** Applies the user's hiding rules for `hostname` to a committed frame. */
export async function injectUserHiding(frame: FrameTarget, hostname: string): Promise<void> {
  const selectors = userHidingFor(await getSites(), hostname);
  if (!selectors.length) return;
  await browser.scripting.insertCSS({ target: injectionTarget(frame), css: hidingCss(selectors), origin: 'USER' }).catch(() => {
    /* frame gone or restricted page */
  });
}

/** Handles messages from the picker. Only top frames of web pages may add or remove rules. */
export function startZapper(): void {
  browser.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
    if (!isZapMessage(msg)) return;
    const hostname = hostnameOf(sender.url);
    const tabId = sender.tab?.id;
    if (!hostname || tabId === undefined || sender.frameId !== 0 || sender.id !== browser.runtime.id) {
      sendResponse({ ok: false });
      return;
    }
    const target = injectionTarget({ tabId, frameId: 0, documentId: sender.documentId });
    const css = hidingCss([msg.selector]);
    void (async () => {
      const current = (await getSites())[hostname]?.hide ?? [];
      if (msg.type === 'zap:add') {
        if (current.length >= MAX_RULES_PER_SITE && !current.includes(msg.selector)) return { ok: false, full: true };
        await updateSite(hostname, { hide: [...current.filter((s) => s !== msg.selector), msg.selector] });
        await browser.scripting.insertCSS({ target, css, origin: 'USER' });
      } else {
        await updateSite(hostname, { hide: current.filter((s) => s !== msg.selector) });
        await browser.scripting.removeCSS({ target, css, origin: 'USER' });
      }
      return { ok: true };
    })().then(sendResponse, () => sendResponse({ ok: false }));
    return true;
  });
}
