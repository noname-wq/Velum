/**
 * Breakage hint, popup side: decides from the tab's signals and request log
 * whether to suggest “Fix this site”, and dismisses or clears the signals.
 */
import { browser } from 'wxt/browser';
import { isExtension } from '../platform/ext';
import { blockedOnPage, breakageHint, hintKey, type BreakageState, type HintReason } from './breakage-core';
import type { BreakageMessage } from './breakage';
import { logKey, type TabLog } from './request-log-core';

export async function getBreakageHint(
  tabId: number,
  host: string,
  page: { paused: boolean; fixing: boolean },
): Promise<HintReason[] | null> {
  if (!isExtension) return null;
  const [hint, log] = [hintKey(tabId), logKey(tabId)];
  const stored = await browser.storage.session.get([hint, log]);
  const state = stored[hint] as BreakageState | undefined;
  if (!state) return null;
  const entries = (stored[log] as TabLog | undefined)?.entries ?? [];
  return breakageHint(state, { host, ...page, blocked: blockedOnPage(entries) }, Date.now());
}

/** Forgets the tab's signals; `dismiss` also keeps the hint away for the site in this tab. */
export async function clearBreakageHint(tabId: number | null, dismiss = false): Promise<void> {
  if (!isExtension || tabId === null) return;
  const msg: BreakageMessage = { type: 'breakage:clear', tabId, dismiss };
  await browser.runtime.sendMessage(msg).catch(() => {});
}

/** One line per reason, for the popup. */
export function describeReason(r: HintReason): string {
  if (r.kind === 'reloads') return `You reloaded it ${r.count} times in the last few minutes.`;
  const errors = r.errors === 1 ? 'a script error' : `${r.errors} script errors`;
  const blocked = r.blocked === 1 ? 'one of its scripts or data requests' : `${r.blocked} of its scripts and data requests`;
  return `It reported ${errors} after Velum blocked ${blocked}.`;
}
