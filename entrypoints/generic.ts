/**
 * Lazy generic element hiding. Registered by the background (see
 * `syncGenericCosmetics` in `src/engine/cosmetic.ts`) on every page where
 * element hiding runs, at document_start in all frames.
 *
 * It reports the classes and ids the frame uses, in small batches as the page
 * builds; the background inserts the generic selectors filed under them as a
 * user stylesheet. Nothing about the page leaves the browser.
 */
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { browser } from 'wxt/browser';
import type { GenericMessage } from '@/src/engine/cosmetic';

/** Batches after the first one wait this long, so a busy page sends few messages. */
const BATCH_MS = 50;

export default defineUnlistedScript(() => {
  const g = globalThis as { __velumGeneric?: { release(): void } };
  if (g.__velumGeneric) return;

  const seen = new Set<string>();
  let fresh: string[] = [];
  let roots: Element[] = [];
  let first = true;
  let settled = false;
  let timer = 0;

  const note = (key: string) => {
    if (seen.has(key)) return;
    seen.add(key);
    fresh.push(key);
  };
  const noteElement = (el: Element) => {
    if (el.id) note(`#${el.id}`);
    const { classList } = el;
    for (let i = 0; i < classList.length; i++) note(`.${classList[i]}`);
  };

  const send = (msg: Omit<GenericMessage, 'type'>) =>
    browser.runtime.sendMessage({ type: 'generic:keys', ...msg } satisfies GenericMessage).catch(() => {
      /* extension reloaded */
    });

  const flush = () => {
    timer = 0;
    for (const root of roots) {
      noteElement(root);
      for (const el of root.querySelectorAll('[id],[class]')) noteElement(el);
    }
    roots = [];
    if (!fresh.length && !first) return;
    const keys = fresh;
    fresh = [];
    void send({ keys, any: first, settled });
    first = false;
  };
  const schedule = () => {
    if (!timer) timer = window.setTimeout(flush, first ? 0 : BATCH_MS);
  };

  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes') noteElement(r.target as Element);
      else for (const n of r.addedNodes) if (n.nodeType === Node.ELEMENT_NODE) roots.push(n as Element);
    }
    if (fresh.length || roots.length) schedule();
  }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['id', 'class'] });

  if (document.documentElement) roots.push(document.documentElement);
  schedule();

  // Cookie auto-reject runs in this world too: once it has settled, the
  // cookie-notice lists held back until then are applied to what was seen.
  g.__velumGeneric = {
    release() {
      if (settled) return;
      settled = true;
      flush();
      void send({ keys: [...seen], any: true, settled, consentOnly: true });
    },
  };
});
