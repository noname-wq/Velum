/**
 * Breakage hint, relay: passes the page probe's error counts
 * (`breakage-probe.js`, main world) to the background. Registered with the
 * probe at document_start in the top frame, in the isolated world.
 */
import { browser } from 'wxt/browser';
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { PROBE_HELLO, PROBE_OFFER, PROBE_READY } from '@/src/engine/breakage-core';
import type { BreakageMessage } from '@/src/engine/breakage';

export default defineUnlistedScript(() => {
  // `crypto.randomUUID` is missing on plain-http pages.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const channel = `velum-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
  const offer = () => document.dispatchEvent(new CustomEvent(PROBE_OFFER, { detail: channel }));
  const stop = () => document.removeEventListener(PROBE_HELLO, offer);

  document.addEventListener(channel, (e) => {
    const detail = String((e as CustomEvent).detail);
    if (detail === PROBE_READY) return stop();
    const [errors = 0, missing = 0] = detail.split(',').map(Number);
    const msg: BreakageMessage = { type: 'breakage:errors', errors, missing };
    browser.runtime.sendMessage(msg).catch(() => {});
  });
  // The probe may already be listening, or may say hello right after.
  document.addEventListener(PROBE_HELLO, offer);
  offer();
  setTimeout(stop, 0);
});
