import { beforeEach, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';

const ALARM = 'velum-filter-updates';

beforeEach(() => {
  fakeBrowser.reset();
  vi.resetModules();
  vi.stubGlobal('__VELUM_UPDATE_URL__', 'https://updates.example/v1/');
  vi.stubGlobal('__VELUM_UPDATE_KEY__', 'key');
  vi.stubGlobal('__VELUM_BUILD_ID__', '0123456789abcdef');
});

it('checks as often as updates are published, also where an earlier version set another interval', async () => {
  const { CHECK_INTERVAL_MINUTES, scheduleUpdateChecks } = await import('@/src/engine/updates');
  await fakeBrowser.alarms.create(ALARM, { delayInMinutes: 900, periodInMinutes: 24 * 60 });
  await scheduleUpdateChecks(true);
  const alarm = await fakeBrowser.alarms.get(ALARM);
  expect(alarm?.periodInMinutes).toBe(CHECK_INTERVAL_MINUTES);

  // Later starts leave the alarm alone: replacing it each time would check at every start.
  await scheduleUpdateChecks(true);
  expect((await fakeBrowser.alarms.get(ALARM))?.scheduledTime).toBe(alarm?.scheduledTime);
  await scheduleUpdateChecks(false);
  expect(await fakeBrowser.alarms.get(ALARM)).toBeUndefined();
});
