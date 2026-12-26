/**
 * Cookie banners: automatic “reject all”. Injected by the background (see
 * `injectAutoReject` in `src/engine/auto-reject.ts`) only into frames of sites
 * where auto-reject is on; the config and the rules that can apply to the frame
 * are passed in a second call. Runs in the isolated world.
 */
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { browser } from 'wxt/browser';
import { consentEvent } from '@/src/engine/consent-log-core';
import AutoConsent, { type Config, type ContentScriptMessage, type CompactCMPRuleset, type ConsentState } from '@duckduckgo/autoconsent';

type Lifecycle = ConsentState['lifecycle'];
const DONE = new Set<Lifecycle>(['nothingDetected', 'optOutSucceeded', 'optOutFailed', 'optInSucceeded', 'optInFailed', 'done']);
const BUSY = new Set<Lifecycle>(['cmpDetected', 'openPopupDetected', 'runningOptOut']);
/** Without a consent platform in sight, hiding waits this long. */
const SETTLE_IDLE_MS = 2000;
/** With one found, hiding waits at most this long for it to be answered. */
const SETTLE_BUSY_MS = 10_000;

export default defineUnlistedScript(() => {
  const g = globalThis as { __velumAutoReject?: (config: Partial<Config>, compact: CompactCMPRuleset) => void };
  let started = false;
  g.__velumAutoReject = (config, compact) => {
    if (started) return;
    started = true;
    let consent: AutoConsent | null = null;

    // Tell the background once auto-reject is done with this frame, so it can
    // apply the cookie-banner hiding it held back. Known consent platforms are
    // prehidden meanwhile; a page without one is settled after a short wait.
    let settled = false;
    let timer = 0;
    const settle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void browser.runtime.sendMessage({ type: 'autoReject:settled' }).catch(() => {});
      // Lazy generic hiding (`generic.js`, same world) held back the cookie-notice lists too.
      (globalThis as { __velumGeneric?: { release(): void } }).__velumGeneric?.release();
    };
    const settleIn = (ms: number) => {
      clearTimeout(timer);
      timer = window.setTimeout(settle, ms);
    };
    settleIn(SETTLE_IDLE_MS);

    const send = async (msg: ContentScriptMessage): Promise<void> => {
      // What happened to a banner, for the request log.
      const event = consentEvent(msg);
      if (event) {
        void browser.runtime.sendMessage(event).catch(() => {});
        return;
      }
      switch (msg.type) {
        // The library asks for its config once constructed (passing it to the
        // constructor would prehide before the instance is ready).
        case 'init':
          await Promise.resolve();
          await consent?.receiveMessageCallback({ type: 'initResp', config: config as Config, rules: { autoconsent: [], compact } });
          return;
        case 'report': {
          const { lifecycle } = msg.state;
          if (DONE.has(lifecycle)) settle();
          // A consent platform was found: give it time to show and be answered.
          else if (BUSY.has(lifecycle) && !settled) settleIn(SETTLE_BUSY_MS);
          return;
        }
        // Steps that need the page's own consent API run a predefined snippet,
        // chosen by id, in the page's main world through the background.
        case 'eval': {
          let result = false;
          try {
            result = msg.snippetId
              ? Boolean(await browser.runtime.sendMessage({ type: 'autoReject:eval', snippetId: msg.snippetId }))
              : false;
          } catch {
            /* extension reloaded */
          }
          await consent?.receiveMessageCallback({ type: 'evalResp', id: msg.id, result });
          return;
        }
      }
    };
    consent = new AutoConsent(send);
  };
});
