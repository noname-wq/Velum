/**
 * Procedural cosmetic filtering. Injected by the background (see
 * `injectProcedural` in `src/engine/cosmetic.ts`) only into frames whose site
 * has procedural filters; the selectors are passed in a second call.
 */
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { runProcedural } from '@/src/engine/procedural';

export default defineUnlistedScript(() => {
  const g = globalThis as { __velumProcedural?: (selectors: string[]) => void };
  // Selectors can arrive in more than one call (cookie-banner hiding waits for
  // auto-reject); each selector runs once.
  const seen = new Set<string>();
  g.__velumProcedural = (selectors) => {
    const fresh = selectors.filter((sel) => !seen.has(sel));
    for (const sel of fresh) seen.add(sel);
    if (fresh.length) runProcedural(fresh);
  };
});
