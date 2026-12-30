import { describe, expect, it } from 'vitest';
import { HttpError, isPassingFailure, retry } from '../scripts/lib/retry';
import { failureReason, KEEP_AT_MOST, releasesToServe, type Release } from '../scripts/publish-updates';

const DAY = 86_400_000;
const NOW = Date.parse('2027-06-01T00:00:00Z');
const release = (tagName: string, daysAgo: number, extra: Partial<Release> = {}): Release => ({
  tagName,
  publishedAt: new Date(NOW - daysAgo * DAY).toISOString(),
  isDraft: false,
  isPrerelease: false,
  ...extra,
});

describe('releases that get filter updates', () => {
  it('are those people may still have: replaced less than sixty days ago', () => {
    const releases = [release('v5', 1), release('v4', 20), release('v3', 50), release('v2', 100), release('v1', 200)];
    // v2 came out long ago but was the latest until fifty days ago; v1 was replaced a hundred days ago.
    expect(releasesToServe(releases, NOW)).toEqual(['v5', 'v4', 'v3', 'v2']);
  });

  it('are at least the last three, in order of publication', () => {
    expect(releasesToServe([release('v1', 900), release('v3', 300), release('v2', 600), release('v0', 990)], NOW)).toEqual(['v3', 'v2', 'v1']);
  });

  it('leave out drafts and previews, and stay bounded', () => {
    const many = Array.from({ length: 30 }, (_, i) => release(`v${i}`, i));
    expect(releasesToServe([release('draft', 0, { isDraft: true }), release('beta', 0, { isPrerelease: true }), ...many], NOW)).toEqual(
      many.slice(0, KEEP_AT_MOST).map((r) => r.tagName),
    );
  });
});

describe('retries', () => {
  const failing = (times: number, err = new Error('down')) => {
    let calls = 0;
    return () => {
      if (++calls <= times) throw err;
      return calls;
    };
  };
  const pauses: number[] = [];
  const sleep = async (ms: number) => void pauses.push(ms);

  it('try again after each pause until the work succeeds', async () => {
    pauses.length = 0;
    await expect(retry(failing(2), { delays: [10, 20, 30], sleep })).resolves.toBe(3);
    expect(pauses).toEqual([10, 20]);
  });

  it('give up with the last error when the pauses run out', async () => {
    pauses.length = 0;
    await expect(retry(failing(9), { delays: [10, 20], sleep })).rejects.toThrow('down');
    expect(pauses).toEqual([10, 20]);
  });

  it('do not repeat what cannot pass', async () => {
    pauses.length = 0;
    await expect(retry(failing(1, new HttpError(404)), { delays: [10], retryable: isPassingFailure, sleep })).rejects.toThrow('HTTP 404');
    expect(pauses).toEqual([]);
    expect([408, 429, 500, 503].every((s) => isPassingFailure(new HttpError(s)))).toBe(true);
    expect(isPassingFailure(new TypeError('fetch failed'))).toBe(true);
  });
});

describe('the reason a command failed', () => {
  it('is the list that could not be built, else the last error, else the last line', () => {
    expect(failureReason('  ! a: HTTP 500 — trying again in 2 s\n  ✗ EasyList: HTTP 503 — not bundled\nnpm error code 1\n')).toBe(
      '✗ EasyList: HTTP 503 — not bundled',
    );
    expect(failureReason('Error: boom\n    at main\n')).toBe('Error: boom');
    const npm = 'npm error code ECONNRESET\nnpm error network aborted\nnpm error A complete log of this run can be found in: /x.log\n';
    expect(failureReason(npm)).toBe('npm error network aborted');
    expect(failureReason('one\ntwo\n')).toBe('two');
    expect(failureReason('')).toBe('');
  });
});
