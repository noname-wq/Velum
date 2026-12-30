/**
 * Another try for work that fails for passing reasons: a list server, GitHub or
 * the package registry not answering for a moment. Only Node's own modules may
 * be imported here: `publish-updates.ts` uses it before any `npm ci`.
 */

export interface RetryOptions {
  /** Pause before each further attempt, ms; their number is the number of retries. */
  delays: readonly number[];
  /** Errors another attempt may get past (every error by default). */
  retryable?: (err: Error) => boolean;
  onRetry?: (err: Error, delay: number) => void;
  sleep?: (ms: number) => Promise<unknown>;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function retry<T>(task: () => T | Promise<T>, { delays, retryable, onRetry, sleep = wait }: RetryOptions): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await task();
    } catch (err) {
      const delay = delays[i];
      if (delay === undefined || retryable?.(err as Error) === false) throw err;
      onRetry?.(err as Error, delay);
      await sleep(delay);
    }
  }
}

export class HttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

/** Network failures and timeouts, and the statuses that pass: not a missing or forbidden file. */
export const isPassingFailure = (err: Error) => !(err instanceof HttpError) || err.status === 408 || err.status === 429 || err.status >= 500;
