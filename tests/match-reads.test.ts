import { describe, expect, it } from 'vitest';
import { canReadNow, NO_READS, READ_GAP_MS, READ_LIMIT, readDelay, readStarted, canSpare } from '@/src/engine/match-reads-core';

const T0 = 1_800_000_000_000;

describe('readDelay', () => {
  it('starts at once and answers the first pages quickly', () => {
    expect(readDelay(NO_READS, T0)).toBe(0);
    expect(readDelay(readStarted(NO_READS, T0), T0 + 500)).toBe(1500);
  });

  it('never exceeds the browser’s 20 reads in any 10 minutes, and never stalls for long', () => {
    let state = NO_READS;
    const times: number[] = [];
    for (let now = T0; now < T0 + 60 * 60_000; ) {
      const delay = readDelay(state, now);
      expect(delay).toBeLessThanOrEqual(READ_GAP_MS);
      now += delay;
      state = readStarted(state, now);
      times.push(now);
    }
    for (const t of times) expect(times.filter((x) => x >= t && x < t + 10 * 60_000).length).toBeLessThanOrEqual(READ_LIMIT);
  });

  it('waits after a refused read', () => {
    expect(readDelay({ ...NO_READS, retryAt: T0 + 5000 }, T0)).toBe(5000);
  });

  it('keeps two reads for what the user asks for, within the browser’s limit', () => {
    let state = NO_READS;
    for (let i = 0; i < READ_LIMIT; i++) state = readStarted(state, T0 + i);
    const now = T0 + 1000;
    expect(readDelay(state, now)).toBeGreaterThan(0);
    for (const left of [2, 1]) {
      expect(canReadNow(state, now), `${left} left`).toBe(true);
      state = readStarted(state, now);
    }
    expect(canReadNow(state, now)).toBe(false);
    expect(canReadNow({ ...NO_READS, retryAt: now + 1 }, now)).toBe(false);
  });

  it('spends reads on exceptions only while there are plenty', () => {
    let state = NO_READS;
    for (let i = 0; i < 4; i++) state = readStarted(state, T0 + i);
    expect(canSpare(NO_READS, T0)).toBe(true);
    expect(canSpare(state, T0 + 10)).toBe(false);
  });
});
