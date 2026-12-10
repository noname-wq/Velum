/**
 * Breakage hint, page side: counts uncaught script errors in the top frame.
 * Registered by the background (`syncBreakageProbe` in
 * `src/engine/breakage.ts`) in the page's main world at document_start, except
 * on paused sites, because Chromium never delivers a page's error events to an
 * isolated world.
 *
 * Only counts leave this script, to `breakage-relay.js` under an event name the
 * relay picked at random (see `PROBE_HELLO`). Nothing is kept on `window`, and
 * the built-ins it uses are captured before any page script runs.
 */
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { MISSING_SCRIPT_PATTERN, PROBE_HELLO, PROBE_OFFER, PROBE_READY } from '@/src/engine/breakage-core';

export default defineUnlistedScript(() => {
  const missingScript = new RegExp(MISSING_SCRIPT_PATTERN);
  const target = EventTarget.prototype;
  const add = target.addEventListener;
  const remove = target.removeEventListener;
  const dispatch = target.dispatchEvent;
  const Custom = CustomEvent;
  const Err = ErrorEvent;
  const later = setTimeout;
  const root = document;

  let channel = '';
  let errors = 0;
  let missing = 0;
  let timer: ReturnType<typeof setTimeout> | 0 = 0;
  const send = (detail: string) => dispatch.call(root, new Custom(channel, { detail }));
  const report = () => {
    timer = 0;
    if (channel) send(`${errors},${missing}`);
  };

  const onOffer = (e: Event) => {
    remove.call(root, PROBE_OFFER, onOffer);
    channel = String((e as CustomEvent).detail);
    send(PROBE_READY);
    if (errors) report();
  };
  add.call(root, PROBE_OFFER, onOffer);
  dispatch.call(root, new Custom(PROBE_HELLO));
  // The relay answers at once or not at all; never listen for offers from the page.
  later(() => remove.call(root, PROBE_OFFER, onOffer), 0);

  add.call(
    window,
    'error',
    (e: Event) => {
      // Failed resource loads arrive here too, as plain events; only script errors count.
      if (!(e instanceof Err)) return;
      errors++;
      const err: unknown = e.error;
      const name = err && typeof err === 'object' && typeof (err as Error).name === 'string' ? (err as Error).name : '';
      if (missingScript.test(`${name}: ${e.message}`)) missing++;
      timer ||= later(report, 300);
    },
    true,
  );
});
