/**
 * Ends temporary pauses, background side (`src/storage/pauses.ts`): timed ones
 * with an alarm, the others when their tab closes. Removing a pause counts as a
 * change of the sites (`kv.watch`), which syncs the engine.
 */
import { browser } from 'wxt/browser';
import { PAUSES_KEY } from '../platform/ext';
import { activePauses, getStoredPauses, nextEnd, savePauses } from '../storage/pauses';

export const PAUSE_ALARM = 'velum-pause-end';

/** Drops the pauses that are over and plans the end of the next one. */
export async function endPauses(): Promise<void> {
  const stored = await getStoredPauses();
  if (!Object.keys(stored).length) return;
  const open = new Set((await browser.tabs.query({})).map((t) => t.id));
  const active = activePauses(stored, Date.now(), open);
  if (Object.keys(active).length !== Object.keys(stored).length) await savePauses(active);
  const end = nextEnd(active);
  if (end === null) await browser.alarms.clear(PAUSE_ALARM);
  else await browser.alarms.create(PAUSE_ALARM, { when: end });
}

export function startPauses(): void {
  let jobs: Promise<void> = Promise.resolve();
  const run = () => {
    jobs = jobs.then(endPauses).catch((err) => console.error('[velum] pauses', err));
  };
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === PAUSE_ALARM) run();
  });
  browser.tabs.onRemoved.addListener(run);
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && PAUSES_KEY in changes) run();
  });
  // Whatever ended while the background was not running.
  run();
}
