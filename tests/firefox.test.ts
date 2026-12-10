import { describe, expect, it } from 'vitest';
import { adaptRulesForFirefox } from '../scripts/lib/firefox';

describe('adaptRulesForFirefox', () => {
  const rule = (id: number, condition: Record<string, unknown>) => ({ id, action: { type: 'block' }, condition });

  it('removes Chromium-only resource types and keeps response-header rules', () => {
    const { rules, dropped } = adaptRulesForFirefox([
      rule(1, { urlFilter: 'a', resourceTypes: ['script', 'webtransport', 'webbundle'] }),
      rule(2, { urlFilter: 'b', resourceTypes: ['webtransport'] }),
      rule(3, { urlFilter: 'c', excludedResourceTypes: ['webbundle'] }),
      rule(4, { urlFilter: 'd', responseHeaders: [{ header: 'x' }] }),
      rule(5, { urlFilter: 'e' }),
    ]);
    expect(rules).toEqual([
      rule(1, { urlFilter: 'a', resourceTypes: ['script'] }),
      rule(3, { urlFilter: 'c' }),
      rule(4, { urlFilter: 'd', responseHeaders: [{ header: 'x' }] }),
      rule(5, { urlFilter: 'e' }),
    ]);
    expect(dropped).toBe(1);
  });
});
