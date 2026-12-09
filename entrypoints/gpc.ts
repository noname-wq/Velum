/**
 * Global Privacy Control in the page. Registered by the background (see
 * `syncGpcScript` in `src/engine/privacy.ts`) in the page's main world at
 * document_start in every frame, except on paused sites.
 *
 * Exposes `navigator.globalPrivacyControl === true`
 * (https://w3c.github.io/gpc/), the script-visible half of the `Sec-GPC: 1`
 * header Velum sends. A browser that implements GPC itself is left alone.
 */
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';

export default defineUnlistedScript(() => {
  if ('globalPrivacyControl' in Navigator.prototype) return;
  Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', {
    get: () => true,
    configurable: true,
    enumerable: true,
  });
});
