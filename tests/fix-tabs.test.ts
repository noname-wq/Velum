import { beforeEach, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { testExclusions } from '@/src/engine/fix';
import { FIX_TABS_KEY, fixKey, startFix, testPlan } from '@/src/engine/fix-core';

beforeEach(() => fakeBrowser.reset());

it('finds running “Fix this site” tests without reading the request logs', async () => {
  const state = startFix(7, 'news.example', []);
  const plan = testPlan(state);
  await fakeBrowser.storage.session.set({ [fixKey(7)]: state, [FIX_TABS_KEY]: [7], 'log:7': { entries: [] } });
  const get = vi.spyOn(fakeBrowser.storage.session, 'get');
  const out = await testExclusions();
  expect(out.cosmetics).toEqual(plan.cosmetics ? ['news.example'] : []);
  expect(plan.cosmetics).toBe(true);
  for (const [keys] of get.mock.calls) {
    expect(keys).not.toBeNull();
    expect([keys].flat()).not.toContain('log:7');
  }
});
