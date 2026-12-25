import { expect, it, vi } from 'vitest';
import { countMatched } from '@/src/engine/dnr';

const net = vi.hoisted(() => ({ matches: [] as unknown[] }));
vi.mock('@/src/engine/net', () => ({
  USES_WEBREQUEST: true,
  net: () => ({ getMatchedRules: async () => ({ rulesMatchedInfo: net.matches }) }),
}));

it('counts blocks and replacements, not exceptions or header rules (Firefox)', async () => {
  const match = (action: string) => ({ rule: { rulesetId: 'ads-easylist', ruleId: 1 }, tabId: 1, timeStamp: 1, action });
  net.matches = ['block', 'redirect', 'allow', 'allowAllRequests', 'modifyHeaders'].map(match);
  expect(await countMatched(1, 0)).toMatchObject({ total: 2, ads: 2 });
  // Matches of the next page, already loading.
  expect(await countMatched(1, 0, 1)).toMatchObject({ total: 0 });
});
