/**
 * How scriptlet calls that arrive as data (filter updates, the user's filters,
 * filters for the frames inside a site) reach the code that runs them.
 *
 * The background injects two things into a frame's main world at once: the calls
 * (`handOver`), and the packaged implementations they need followed by `RUN_FILE`.
 * Waiting for one before sending the other would cost a round trip, during
 * which the page's first scripts run. Nothing says which of the two arrives first,
 * so whichever comes second runs the calls and deletes the global they share.
 *
 * One hand-over per document: a second one would find the global gone or half
 * filled. `injectScriptletCalls` therefore collects every call for a frame.
 */

/** Global that the implementations and the calls meet in (deleted on use). */
export const RUNNER_GLOBAL = '__velumScriptlets';
/** The calls waiting in it, or `true` when the implementations wait for them; no function has this name. */
export const RUN_KEY = '';
/** Path relative to `public/`. */
export const RUN_FILE = 'scriptlets/lib/run.js';

/** Runs in the page: hands `calls` (implementation → calls) over, or runs them if the code is there already. */
export function handOver(global: string, key: string, calls: Record<string, string[][]>, host: string): void {
  type Registry = Record<string, unknown>;
  const g = globalThis as unknown as Record<string, Registry | undefined>;
  let reg = Object.prototype.hasOwnProperty.call(g, global) ? g[global] : undefined;
  if (!reg || typeof reg !== 'object') {
    reg = {};
    try {
      Object.defineProperty(g, global, { value: reg, configurable: true, enumerable: false, writable: false });
    } catch {
      return;
    }
  }
  // Calls still waiting are of a document this frame has left (see `isStillThere`): these replace them.
  if (reg[key] !== true) {
    reg[key] = { calls, host };
    return;
  }
  try {
    delete g[global];
  } catch {
    /* not configurable: leave it */
  }
  for (const fn of Object.keys(calls)) {
    const run = reg[fn];
    if (typeof run === 'function') (run as (calls: string[][], host: string) => void)(calls[fn]!, host);
  }
}
