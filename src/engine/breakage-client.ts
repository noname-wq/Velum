/**
 * Breakage hint, popup side: decides from the tab's signals and request log
 * whether to suggest “Fix this site”, and dismisses or clears the signals.
 */
import { t, tp } from '../i18n';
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
  if (r.kind === 'reloads') return tp('hint_reloads', r.count);
  return t('hint_errors', { errors: tp('hint_script_errors', r.errors), blocked: tp('hint_blocked_requests', r.blocked) });
}
