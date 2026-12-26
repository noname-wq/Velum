/**
 * Request log relay, pure part: the messages Firefox's DevTools panel sends the
 * background, and the checks on them.
 *
 * Firefox gives DevTools pages only the APIs content scripts get: no `tabs`,
 * `storage.session` or `scripting`. The panel there reads the inspected tab's
 * log, its page activity and the open tabs through the background
 * (`request-log-relay.ts`), and hears about log changes over a port. Rule
 * details (`describeRule`) still come from `storage.local` and the bundled
 * source files, which DevTools pages can read.
 */
import { isConsentKey } from './consent-log-core';
import { isLogKey } from './request-log-core';

/** Port the panel opens to hear which tabs' logs changed (the background posts `number[]`). */
export const LOG_WATCH_PORT = 'velum:log-watch';

export type LogRelayMessage =
  | { type: 'log:tabs' }
  | { type: 'log:read'; tabId: number }
  | { type: 'log:activity'; tabId: number }
  | { type: 'log:consent'; tabId: number }
  | { type: 'log:dashboard'; tabId: number };

const WITH_TAB = new Set(['log:read', 'log:activity', 'log:consent', 'log:dashboard']);

export function isLogRelayMessage(msg: unknown): msg is LogRelayMessage {
  if (typeof msg !== 'object' || msg === null) return false;
  const { type, tabId } = msg as { type?: unknown; tabId?: unknown };
  if (type === 'log:tabs') return true;
  return typeof type === 'string' && WITH_TAB.has(type) && Number.isInteger(tabId) && (tabId as number) >= 0;
}

/** True for messages from Velum's own pages (never content scripts, which carry the web page's address). */
export function fromExtensionPage(sender: { id?: string; url?: string } | undefined, runtimeId: string, baseUrl: string): boolean {
  return !!sender && sender.id === runtimeId && typeof sender.url === 'string' && sender.url.startsWith(baseUrl);
}

/** Tab ids whose log or cookie banners changed, from a `storage.session` change set. */
export function changedLogTabs(changes: Record<string, unknown>): number[] {
  const keys = Object.keys(changes).filter((k) => isLogKey(k) || isConsentKey(k));
  return [...new Set(keys.map((k) => Number(k.slice(k.indexOf(':') + 1))))];
}

let relay = false;

/** Firefox DevTools panel: read the log through the background from now on. */
export function useLogRelay(): void {
  relay = true;
}

/** Whether this page reads the log through the background (`useLogRelay`). */
export const logRelay = (): boolean => relay;
