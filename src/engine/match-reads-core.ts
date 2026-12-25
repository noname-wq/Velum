/**
 * When to ask Chromium which rules matched (pure).
 *
 * `declarativeNetRequest.getMatchedRules` may be called 20 times in 10
 * minutes, for the whole extension; further calls fail. The request log
 * therefore reads the matches of every tab in one call, only when a request
 * waits for its rule: quickly at first, then at a pace that never runs out.
 */

/** Calls Velum allows itself per window, below the browser's 20. */
export const READ_LIMIT = 18;
/** Including the reads kept for something the user just asked for. */
const URGENT_LIMIT = 20;
/** The browser's 10-minute window, with some slack. */
export const READ_WINDOW_MS = 10 * 60_000 + 5000;
/** Reads in a window that may follow each other closely. */
const BURST = 8;
const BURST_GAP_MS = 2000;
/** Pace after the burst, and the wait after a failed read. */
export const READ_GAP_MS = 60_000;
/** A read only for exceptions, which nothing else depends on, may use this many reads of a window. */
const SPARE_READS = 4;

/** Reads so far (`storage.session`, so that a restarted background keeps to the limit). */
export interface ReadState {
  /** Times of the reads in the current window, oldest first. */
  times: number[];
  /** Start of the last successful read: earlier requests have been explained as far as they can be. */
  covered: number;
  /** No read before this time (after a failed one). */
  retryAt: number;
}

export const NO_READS: ReadState = { times: [], covered: 0, retryAt: 0 };

const recent = (s: ReadState, now: number) => s.times.filter((t) => t > now - READ_WINDOW_MS && t <= now);

/** Milliseconds until the next read may start. */
export function readDelay(s: ReadState, now: number): number {
  const times = recent(s, now);
  let at = s.retryAt;
  if (times.length) at = Math.max(at, times.at(-1)! + (times.length < BURST ? BURST_GAP_MS : READ_GAP_MS));
  if (times.length >= READ_LIMIT) at = Math.max(at, times[times.length - READ_LIMIT]! + READ_WINDOW_MS);
  return Math.max(0, at - now);
}

/** Whether a read may be spent on naming exceptions alone. */
export const canSpare = (s: ReadState, now: number) => recent(s, now).length < SPARE_READS;

/** Whether a read the user is waiting for may start now, whatever the pace. */
export const canReadNow = (s: ReadState, now: number) => now >= s.retryAt && recent(s, now).length < URGENT_LIMIT;

/** The state once a read starts at `now` (it counts whether or not it succeeds). */
export const readStarted = (s: ReadState, now: number): ReadState => ({ ...s, times: [...recent(s, now), now] });
