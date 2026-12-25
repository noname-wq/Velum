import { expect, it, vi } from 'vitest';
import { setTestRules } from '@/src/engine/dnr';
import type { Rule } from '@/src/engine/dnr-match';

const update = vi.hoisted(() => vi.fn(async (_: { removeRuleIds: number[]; addRules: unknown[] }) => {}));
vi.mock('@/src/engine/net', () => ({ USES_WEBREQUEST: false, net: () => ({ updateSessionRules: update }) }));

it('lets every request of the tab through on its own, not through the page', async () => {
  await setTestRules(7, { all: true, hosts: [] });
  const { removeRuleIds, addRules } = update.mock.lastCall![0];
  expect(removeRuleIds).toEqual([7]);
  expect(addRules).toHaveLength(1);
  const rule = addRules[0] as Rule;
  // `allowAllRequests` reaches a page's first requests too late in Chromium.
  expect(rule.action.type).toBe('allow');
  expect(rule.condition.tabIds).toEqual([7]);
  for (const type of ['main_frame', 'sub_frame', 'script', 'image', 'xmlhttprequest']) expect(rule.condition.resourceTypes).toContain(type);
});

it('is removed when the test ends', async () => {
  await setTestRules(7, null);
  expect(update.mock.lastCall![0]).toEqual({ removeRuleIds: [7], addRules: [] });
});
