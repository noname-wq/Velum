import { describe, expect, it } from 'vitest';
import {
  blockedOnPage,
  breakageHint,
  commitPage,
  isMissingScriptError,
  recordErrors,
  RELOAD_WINDOW_MS,
  type BreakageState,
  type PageFacts,
} from '../src/engine/breakage-core';

const page = (over: Partial<PageFacts> = {}): PageFacts => ({
  host: 'shop.example',
  paused: false,
  fixing: false,
  blocked: { total: 5, active: 2 },
  ...over,
});

/** Commits the host `reloads + 1` times, the later ones as reloads, a second apart. */
function visits(reloads: number, start = 0): BreakageState {
  let s = commitPage(undefined, 'shop.example', false, start);
  for (let i = 1; i <= reloads; i++) s = commitPage(s, 'shop.example', true, start + i * 1000);
  return s;
}

describe('breakage signals', () => {
  it('counts reloads of the same host and starts over on another host', () => {
    const s = visits(2);
    expect(s.reloads).toHaveLength(2);
    expect(commitPage(s, 'other.example', true, 5000).reloads).toEqual([]);
    // Following a link on the same site keeps the reloads but resets the page's errors.
    const linked = commitPage(recordErrors(s, 3, 1), 'shop.example', false, 6000);
    expect(linked.reloads).toHaveLength(2);
    expect(linked.errors).toBe(0);
  });

  it('forgets reloads older than the window', () => {
    const s = visits(2);
    const later = commitPage(s, 'shop.example', true, RELOAD_WINDOW_MS + 10_000);
    expect(later.reloads).toEqual([RELOAD_WINDOW_MS + 10_000]);
  });

  it('keeps a dismissal for the host only', () => {
    const s = { ...visits(1), dismissed: true as const };
    expect(commitPage(s, 'shop.example', true, 9000).dismissed).toBe(true);
    expect(commitPage(s, 'other.example', false, 9000).dismissed).toBeUndefined();
  });

  it('only lets error counts grow, within sane bounds', () => {
    const s = recordErrors(visits(0), 4, 2);
    expect(recordErrors(s, 1, 0)).toBe(s);
    expect(recordErrors(s, Number.NaN, -3)).toBe(s);
    expect(recordErrors(s, 1e9, 5).errors).toBe(9999);
    // Never more missing-script errors than errors.
    expect(recordErrors(visits(0), 1, 7).missing).toBe(1);
  });

  it('recognises errors left by a script that never loaded', () => {
    expect(isMissingScriptError('ReferenceError', 'googletag is not defined')).toBe(true);
    expect(isMissingScriptError('TypeError', 'window.ga is not a function')).toBe(true);
    expect(isMissingScriptError('TypeError', 'Foo is not a constructor')).toBe(true);
    expect(isMissingScriptError('TypeError', "Cannot read properties of null (reading 'x')")).toBe(false);
    expect(isMissingScriptError('Error', 'Network request failed')).toBe(false);
  });

  it('counts blocked requests that can stop page code', () => {
    expect(
      blockedOnPage([
        { outcome: 'blocked', type: 'script' },
        { outcome: 'blocked', type: 'image' },
        { outcome: 'blocked', type: 'xmlhttprequest' },
        { outcome: 'allowed', type: 'script' },
      ]),
    ).toEqual({ total: 3, active: 2 });
  });
});

describe('breakage hint', () => {
  it('suggests a fix after repeated reloads', () => {
    expect(breakageHint(visits(2), page(), 3000)).toEqual([{ kind: 'reloads', count: 2 }]);
    expect(breakageHint(visits(1), page(), 3000)).toBeNull();
  });

  it('suggests a fix for missing-script errors next to blocked scripts', () => {
    const s = recordErrors(visits(0), 2, 1);
    expect(breakageHint(s, page(), 1000)).toEqual([{ kind: 'errors', errors: 2, blocked: 2 }]);
    expect(breakageHint(s, page({ blocked: { total: 3, active: 0 } }), 1000)).toBeNull();
  });

  it('counts other errors only once the user has reloaded', () => {
    const fresh = recordErrors(visits(0), 3, 0);
    expect(breakageHint(fresh, page(), 1000)).toBeNull();
    const reloaded = recordErrors(visits(1), 3, 0);
    expect(breakageHint(reloaded, page(), 2000)).toEqual([{ kind: 'errors', errors: 3, blocked: 2 }]);
  });

  it('stays quiet when Velum blocked nothing, is paused, is fixing, or was dismissed', () => {
    const s = recordErrors(visits(3), 2, 2);
    expect(breakageHint(s, page({ blocked: { total: 0, active: 0 } }), 4000)).toBeNull();
    expect(breakageHint(s, page({ paused: true }), 4000)).toBeNull();
    expect(breakageHint(s, page({ fixing: true }), 4000)).toBeNull();
    expect(breakageHint({ ...s, dismissed: true }, page(), 4000)).toBeNull();
    expect(breakageHint(s, page({ host: 'other.example' }), 4000)).toBeNull();
    expect(breakageHint(s, page(), 4000)).toHaveLength(2);
  });

  it('lets reloads expire by the time the popup opens', () => {
    expect(breakageHint(visits(2), page(), RELOAD_WINDOW_MS + 5000)).toBeNull();
  });
});
