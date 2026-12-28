/**
 * `$urlskip` filters: tracking redirectors named by filter lists, whose
 * destination is somewhere in the address (`||go.example/?to=$doc,urlskip=?to`).
 *
 * The lists hold a few hundred of them, far more than Chromium's budget of
 * regular-expression rules allows, and only such a rule can carry an address over to
 * `unwrap.html`. So a match takes two rules, both applied before any request
 * is made (`skipRules`): the filter's own, as cheap as a blocking rule, only
 * puts the list's name into the address as a user name, and one regular
 * expression sends every address marked that way to the unwrap page.
 *
 * The page works out the destination with the filters of that list
 * (`skipTarget`). Unlike the redirectors of `unwrap.ts`, a filter may match an
 * address without one: the page then asks the background to let it through.
 *
 * The steps are those of uBlock Origin's `urlskip.js`. Velum applies them to
 * links opened in a tab (pages requested with GET), not to images or frames.
 * `-blocked` changes nothing: skipping a blocked redirector asks it for nothing.
 *
 * This module is pure: the list compiler, the background and the unwrap page share it.
 */
import { matchesCondition, type RuleCondition } from './dnr-match';
import { USER_PRIORITY } from './levels-core';
import type { DnrRule } from '../../scripts/lib/optimize';

/** One `$urlskip` filter in `public/skips/<rulesetId>.json`. */
export interface SkipFilter {
  condition: RuleCondition;
  steps: string[];
  /** The filter as written in the list. */
  source: string;
}

export const skipFile = (rulesetId: string) => `/skips/${rulesetId}.json`;

// ── Filters ─────────────────────────────────────────────────────────────────

const PLAIN_STEPS = new Set(['#', '+https', '-base64', '-safebase64', '-uricomponent', '-blocked']);

function isStep(step: string): boolean {
  if (PLAIN_STEPS.has(step) || /^&[1-9]\d?$/.test(step) || /^\?./.test(step)) return true;
  if (!/^\/.+\/$/.test(step)) return false;
  try {
    // An alternative that matches nothing tells how many groups there are.
    return new RegExp(`${step.slice(1, -1)}|`).exec('')!.length > 1;
  } catch {
    return false;
  }
}

/** The steps of a `urlskip=` value, or null when Velum cannot run one of them. */
export function parseSteps(value: string): string[] | null {
  const steps = value.trim().split(/ +/);
  return steps.every(isStep) ? steps : null;
}

const decodeBase64 = (s: string): string => {
  const raw = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(raw, (c) => c.charCodeAt(0)));
  } catch {
    return raw;
  }
};

/** The address `steps` find in `url`, or null when a step fails or it is not another http(s) address. */
export function runSteps(url: string, steps: readonly string[]): string | null {
  let s = url;
  try {
    for (const step of steps) {
      if (step === '-blocked') continue;
      if (step === '#') s = s.includes('#') ? s.slice(s.indexOf('#') + 1) : '';
      else if (step === '+https') {
        s = s.replace(/^https?:\/\//, '');
        if (/^[\w-]+:\/\//.test(s)) return null;
        s = `https://${s}`;
      } else if (step === '-base64' || step === '-safebase64') s = decodeBase64(s);
      else if (step === '-uricomponent') s = decodeURIComponent(s);
      else if (step[0] === '&') {
        const name = [...new URL(s).searchParams.keys()][Number(step.slice(1)) - 1];
        if (name === undefined) return null;
        s = decodeURIComponent(name);
      } else if (step[0] === '?') {
        const value = new URL(s).searchParams.get(step.slice(1));
        if (value === null) return null;
        s = value.replace(/ /g, '%20');
      } else {
        const found = new RegExp(step.slice(1, -1)).exec(s)?.[1];
        if (found === undefined) return null;
        s = found;
      }
    }
    const target = new URL(s);
    const web = target.protocol === 'http:' || target.protocol === 'https:';
    return web && target.hostname && target.href !== new URL(url).href ? s : null;
  } catch {
    return null;
  }
}

/** Whether a filter of the list takes `url` for a redirector. */
export const isSkippable = (url: string, filters: readonly SkipFilter[]): boolean => filtersFor(url, filters).length > 0;

const filtersFor = (url: string, filters: readonly SkipFilter[]) => {
  const bare = url.split('#')[0]!;
  return filters.filter((f) => matchesCondition(f.condition, { url: bare, type: 'main_frame' }));
};

/** Where a redirector's address leads, by the first filter that finds a destination in it. */
export function skipTarget(url: string, filters: readonly SkipFilter[]): string | null {
  for (const f of filtersFor(url, filters)) {
    const target = runSteps(url, f.steps);
    if (target) return target;
  }
  return null;
}

// ── Rules ───────────────────────────────────────────────────────────────────

/** Rule ids: one per filter, then the rule that sends marked addresses to the unwrap page. */
export const SKIP_RULE_BASE = 30_000;
export const SKIP_RULE_END = 30_999;
export const isSkipRule = (ruleId: number) => ruleId >= SKIP_RULE_BASE && ruleId <= SKIP_RULE_END;
/** Part of Chromium's budgets for dynamic rules, next to `UPDATE_CAPS` and `USER_CAPS`. */
export const SKIP_CAPS = { rules: 400, regex: 20 } as const;

/**
 * Below the malicious-site warning and Velum's own redirectors (`USER_PRIORITY - 1`),
 * so letting an address through never lifts a warning. The rule that acts on the
 * mark and the one that lets an address through go above the filters' own.
 */
const MARK_PRIORITY = USER_PRIORITY - 3;
export const SKIP_PRIORITY = USER_PRIORITY - 2;

const MARK = 'velum-skip-';

/** Rules for the filters of each ruleset. */
export function skipRules(filters: readonly (SkipFilter & { rulesetId: string })[], unwrapPage: string): DnrRule[] {
  let regex = 0;
  const kept = filters
    .filter((f) => f.condition.regexFilter === undefined || ++regex <= SKIP_CAPS.regex)
    .slice(0, SKIP_CAPS.rules);
  if (!kept.length) return [];
  return [
    ...kept.map((f, i) => ({
      id: SKIP_RULE_BASE + i,
      priority: MARK_PRIORITY,
      action: { type: 'redirect', redirect: { transform: { username: `${MARK}${f.rulesetId}` } } },
      // A form sent with POST would lose its data if it had to be let through.
      condition: { ...f.condition, requestMethods: ['get'] },
    })),
    {
      id: SKIP_RULE_END,
      priority: SKIP_PRIORITY,
      action: { type: 'redirect', redirect: { regexSubstitution: `${unwrapPage}#\\2:\\1\\3` } },
      condition: { regexFilter: `^(https?://)${MARK}([a-z0-9-]+)(?::[^@/]*)?@(.*)`, resourceTypes: ['main_frame'] },
    },
  ] as DnrRule[];
}

const MARKED = new RegExp(`^(https?://)${MARK}[a-z0-9-]+(?::[^@/]*)?@`);

/** The address as the page asked for it. A marked one is an address on its way to the unwrap page. */
export const withoutMark = (url: string): string => url.replace(MARKED, '$1');

/** What the unwrap page finds in its fragment: the redirector's address, and the list whose filter matched it. */
export function parseSkip(fragment: string): { rulesetId: string; url: string } | null {
  const m = /^([a-z0-9-]+):(https?:\/\/.*)$/s.exec(fragment);
  return m ? { rulesetId: m[1]!, url: m[2]! } : null;
}
