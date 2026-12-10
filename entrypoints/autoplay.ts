/**
 * “Stop autoplaying video” (a site tweak). Registered by the background
 * (`syncTweakScripts` in `src/engine/tweaks.ts`) in the isolated world at
 * document_start in every frame, where scriptlets run.
 *
 * Pauses audio and video a page starts on its own: a start counts as the
 * user's only right after they clicked, tapped or pressed a key in that frame
 * (`mayPlay`). Once the user started an element, it plays freely. Media the
 * page never attaches to the document, or keeps in a closed shadow root, is
 * out of reach. Nothing is exposed to the page.
 */
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { mayPlay } from '@/src/engine/autoplay-core';

export default defineUnlistedScript(() => {
  let lastGesture = Number.NEGATIVE_INFINITY;
  const startedByUser = new WeakSet<HTMLMediaElement>();
  const gesture = (e: Event) => {
    if (e.isTrusted) lastGesture = performance.now();
  };
  for (const type of ['pointerdown', 'keydown', 'click', 'touchend']) {
    window.addEventListener(type, gesture, { capture: true, passive: true });
  }

  const activation = () => (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive;

  // `play` does not bubble, but a capturing listener on the document sees it.
  document.addEventListener(
    'play',
    (e) => {
      const media = e.target;
      if (!(media instanceof HTMLMediaElement)) return;
      const ok = mayPlay({
        activation: activation(),
        lastGesture,
        now: performance.now(),
        startedByUser: startedByUser.has(media),
      });
      if (ok) startedByUser.add(media);
      else media.pause();
    },
    true,
  );
});
