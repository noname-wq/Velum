/**
 * Page activity probe for the request log. Injected into a tab's frames only
 * when the user opens “On this page” in the dashboard; it reports the classes
 * and ids a frame uses (to resolve lazy generic hiding) and how many elements
 * each hiding selector matches right now. It changes nothing on the page, and
 * the answer goes only to the dashboard.
 */
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { countProcedural } from '@/src/engine/procedural';
import type { ActivityProbe } from '@/src/engine/page-activity-core';

export default defineUnlistedScript(() => {
  const g = globalThis as { __velumActivity?: ActivityProbe };
  if (g.__velumActivity) return;
  g.__velumActivity = {
    keys() {
      const keys = new Set<string>();
      for (const el of document.querySelectorAll('[id],[class]')) {
        if (el.id) keys.add(`#${el.id}`);
        for (const c of el.classList) keys.add(`.${c}`);
      }
      return [...keys];
    },
    count(css, procedural) {
      return {
        css: css.map((sel) => {
          try {
            return document.querySelectorAll(sel).length;
          } catch {
            return -1;
          }
        }),
        procedural: procedural.map((sel) => countProcedural(sel)),
      };
    },
  };
});
