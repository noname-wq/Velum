/**
 * Request log relay (background, Firefox only): serves the DevTools panel,
 * which Firefox gives only content-script APIs. It answers `log:*` messages
 * with the same read-side functions the dashboard calls itself, and posts the
 * tab ids whose log changed to every open `LOG_WATCH_PORT`. Accepted only from
 * Velum's own pages; it reads, never writes (`dashboard` opens a tab).
 */
import { browser } from 'wxt/browser';
import { loggedTabs, readLog, watchLogs } from './request-log-client';
import { readPageActivity, readPageConsent } from './page-activity';
import { fromExtensionPage, isLogRelayMessage, LOG_WATCH_PORT, type LogRelayMessage } from './request-log-relay-core';

const trusted = (sender: { id?: string; url?: string } | undefined) =>
  fromExtensionPage(sender, browser.runtime.id, browser.runtime.getURL('/'));

async function answer(msg: LogRelayMessage): Promise<unknown> {
  switch (msg.type) {
    case 'log:tabs':
      return loggedTabs();
    case 'log:read':
      return readLog(msg.tabId);
    case 'log:activity':
      return readPageActivity(msg.tabId);
    case 'log:consent':
      return readPageConsent(msg.tabId);
    case 'log:dashboard':
      await browser.tabs.create({ url: browser.runtime.getURL(`/dashboard.html#/logger?tab=${msg.tabId}` as '/') });
      return null;
  }
}

export function startLogRelay(): void {
  browser.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
    if (!isLogRelayMessage(msg) || !trusted(sender)) return;
    void answer(msg).then(sendResponse, () => sendResponse(null));
    return true;
  });

  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== LOG_WATCH_PORT) return;
    if (!trusted(port.sender)) return port.disconnect();
    const stop = watchLogs((ids) => {
      try {
        port.postMessage(ids);
      } catch {
        stop();
      }
    });
    port.onDisconnect.addListener(stop);
  });
}
