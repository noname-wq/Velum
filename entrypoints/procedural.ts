/**
 * Procedural cosmetic filtering. Injected by the background (see
 * `injectProcedural` in `src/engine/cosmetic.ts`) only into frames whose site
 * has procedural filters; the selectors are passed in a second call.
 */
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { runProcedural } from '@/src/engine/procedural';

export default defineUnlistedScript(() => {
  const g = globalThis as { __velumProcedural?: (selectors: string[]) => void };
  let started = false;
  g.__velumProcedural = (selectors) => {
    if (started) return;
    started = true;
    runProcedural(selectors);
  };
});
