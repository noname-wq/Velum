/**
 * Breakage hint: the pure part.
 *
 * The background notes, per tab, how often the user reloaded the same site
 * and how many uncaught script errors the current page reported. The popup
 * combines that with what Velum blocked on the page and, when the page looks
 * broken, suggests “Fix this site”. Everything stays in `storage.session`;
 * nothing is reported anywhere.
 */
import type { LogEntry } from './request-log-core';

export interface BreakageState {
  /** Hostname of the top-level page the signals belong to. */
  host: string;
  /** Document the error counts belong to (`webNavigation` document id), when known. */
  documentId?: string;
  /** Times the user reloaded this host in the tab, newest last, within `RELOAD_WINDOW_MS`. */
  reloads: number[];
  /** Uncaught script errors in the current page's top frame. */
  errors: number;
  /** Of those, errors that look like a missing script (`x is not defined`, `x is not a function`). */
  missing: number;
  /** The user dismissed the hint for this host in this tab. */
  dismissed?: true;
}

/** Reloads older than this no longer count. */
export const RELOAD_WINDOW_MS = 3 * 60_000;
/** Most reload times kept. */
const MAX_RELOADS = 10;

/**
 * Handshake between the page probe (main world) and its relay (isolated world),
 * both registered at document_start: the probe says hello, the relay offers a
 * random event name, and from then on counts travel only under that name. Both
 * sides run before any page script, so a page never sees the handshake.
 */
export const PROBE_HELLO = 'velum:breakage-hello';
export const PROBE_OFFER = 'velum:breakage-offer';
/** Sent by the probe under the offered name once it has it. */
export const PROBE_READY = 'ready';

export const hintKey = (tabId: number) => `hint:${tabId}`;
export const isHintKey = (key: string) => key.startsWith('hint:');

/**
 * Errors typical of a script that never loaded: the page calls something the
 * blocked script would have defined. Matched against `name: message`.
 * Passed as source to the page probe, so the probe and the tests agree.
 */
export const MISSING_SCRIPT_PATTERN =
  '^ReferenceError\\b|is not defined|is not a function|is not a constructor';

export function isMissingScriptError(name: string, message: string): boolean {
  return new RegExp(MISSING_SCRIPT_PATTERN).test(`${name}: ${message}`);
}

/**
 * State after a top-level page commits in the tab. Reloads of the same host
 * accumulate; another host starts over. Error counts belong to one page.
 */
export function commitPage(
  prev: BreakageState | undefined,
  host: string,
  reload: boolean,
  now: number,
  documentId?: string,
): BreakageState {
  const doc = documentId ? { documentId } : {};
  if (!prev || prev.host !== host) return { host, ...doc, reloads: [], errors: 0, missing: 0 };
  const recent = prev.reloads.filter((t) => now - t < RELOAD_WINDOW_MS);
  const reloads = (reload ? [...recent, now] : recent).slice(-MAX_RELOADS);
  return { host, ...doc, reloads, errors: 0, missing: 0, ...(prev.dismissed ? { dismissed: true as const } : {}) };
}

/** Records the page's error counts; counts only grow, so a late report cannot lower them. */
export function recordErrors(state: BreakageState, errors: number, missing: number): BreakageState {
  const e = Math.max(state.errors, clampCount(errors));
  const m = Math.min(e, Math.max(state.missing, clampCount(missing)));
  return e === state.errors && m === state.missing ? state : { ...state, errors: e, missing: m };
}

const clampCount = (n: number) => (Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 9999) : 0);

/** Resource types whose blocking can stop a page's own code from working. */
const ACTIVE_TYPES: ReadonlySet<string> = new Set(['script', 'xmlhttprequest', 'sub_frame', 'websocket']);

/** What Velum blocked on the page, from the request log. */
export function blockedOnPage(entries: readonly Pick<LogEntry, 'outcome' | 'type'>[]): { total: number; active: number } {
  let total = 0;
  let active = 0;
  for (const e of entries) {
    if (e.outcome !== 'blocked') continue;
    total++;
    if (ACTIVE_TYPES.has(e.type)) active++;
  }
  return { total, active };
}

export type HintReason =
  | { kind: 'reloads'; count: number }
  | { kind: 'errors'; errors: number; blocked: number };

export interface PageFacts {
  /** Hostname of the page in the tab now. */
  host: string;
  /** Protection paused on the site. */
  paused: boolean;
  /** “Fix this site” is open or running in the tab. */
  fixing: boolean;
  blocked: { total: number; active: number };
}

/**
 * Why the page in the tab looks broken, or null when it does not. Decided
 * only from local signals, and only where Velum blocked something.
 */
export function breakageHint(state: BreakageState | null | undefined, page: PageFacts, now: number): HintReason[] | null {
  if (!state || state.host !== page.host || state.dismissed) return null;
  if (page.paused || page.fixing || page.blocked.total === 0) return null;
  const reloads = state.reloads.filter((t) => now - t < RELOAD_WINDOW_MS).length;
  const reasons: HintReason[] = [];
  if (reloads >= 2) reasons.push({ kind: 'reloads', count: reloads });
  const scriptTrouble =
    page.blocked.active > 0 && (state.missing > 0 || (reloads >= 1 && state.errors > 0));
  if (scriptTrouble) reasons.push({ kind: 'errors', errors: state.errors, blocked: page.blocked.active });
  return reasons.length ? reasons : null;
}
