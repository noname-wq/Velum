/**
 * Filter updates, dashboard side: reads the status the background keeps and
 * asks it to check now. In the design preview it shows a sample status.
 */
import { browser } from 'wxt/browser';
import { isExtension, kv } from '../platform/ext';
import { UPDATE_STATUS_KEY, type UpdateMessage, type UpdateStatus } from './updates';

export { UPDATE_STATUS_KEY, type UpdateStatus };

export async function readUpdateStatus(): Promise<UpdateStatus> {
  if (!isExtension) return preview;
  return kv.get<UpdateStatus>(UPDATE_STATUS_KEY, {});
}

export async function checkUpdatesNow(): Promise<UpdateStatus> {
  if (!isExtension) {
    preview = { ...preview, checkedAt: Date.now(), outcome: 'current' };
    return preview;
  }
  const res = (await browser.runtime.sendMessage({ type: 'updates:check' } satisfies UpdateMessage)) as
    | { ok: true; status: UpdateStatus }
    | { ok: false; error?: string }
    | undefined;
  if (!res?.ok) throw new Error(res?.error ?? 'Velum did not respond');
  return res.status;
}

let preview: UpdateStatus = {
  checkedAt: Date.now() - 3 * 60 * 60 * 1000,
  outcome: 'updated',
  createdAt: Date.now() - 5 * 60 * 60 * 1000,
  appliedAt: Date.now() - 3 * 60 * 60 * 1000,
  lists: 9,
  rules: 214,
  disabled: 37,
};
