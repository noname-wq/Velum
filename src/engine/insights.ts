/**
 * Privacy report recorder (background only). The request log hands over the
 * blocks it has attributed (`takeBlocks`); they are added to `insights` in
 * `storage.local` a few seconds later, in one write. See `insights-core.ts`.
 */
import { browser } from 'wxt/browser';
import { getSettings } from '../storage/settings';
import { addBlocks, INSIGHTS_KEY, isInsights, newInsights, randomSalt, type BlockEvent } from './insights-core';

const FLUSH_DELAY_MS = 5000;

let pending: BlockEvent[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let ops: Promise<void> = Promise.resolve();
const run = (op: () => Promise<void>) => {
  ops = ops.then(op).catch((err) => console.error('[velum] privacy report', err));
};

/** Queues blocks for the report. */
export function noteBlocks(events: BlockEvent[]): void {
  if (!events.length) return;
  pending.push(...events);
  timer ??= setTimeout(() => {
    timer = null;
    run(flush);
  }, FLUSH_DELAY_MS);
}

async function flush() {
  const events = pending;
  pending = [];
  if (!events.length || !(await getSettings()).privacyReport) return;
  const now = Date.now();
  const stored = (await browser.storage.local.get(INSIGHTS_KEY))[INSIGHTS_KEY];
  const data = isInsights(stored) ? stored : newInsights(now, randomSalt());
  await browser.storage.local.set({ [INSIGHTS_KEY]: addBlocks(data, events, now) });
}

/** Called from `syncEngine`: with the report off, nothing is recorded and what was kept is removed. */
export function syncInsights(enabled: boolean): Promise<void> {
  if (enabled) return Promise.resolve();
  pending = [];
  return new Promise((resolve) =>
    run(() => browser.storage.local.remove(INSIGHTS_KEY).finally(resolve)),
  );
}

export type InsightsMessage =
  /** Dashboard → background: “Clear” on the report page; removes the history and starts over with a new salt. */
  { type: 'insights:clear' };

/** Starts handling messages. Call once from the background entrypoint. */
export function startInsights(): void {
  browser.runtime.onMessage.addListener((msg: unknown, sender) => {
    if ((msg as Partial<InsightsMessage> | null)?.type !== 'insights:clear') return;
    // Extension pages only; cleared in the recorder's queue, so a flush in flight cannot bring it back.
    if (sender.id !== browser.runtime.id || !sender.url?.startsWith(browser.runtime.getURL('/'))) return;
    return syncInsights(false).then(() => true);
  });
}
