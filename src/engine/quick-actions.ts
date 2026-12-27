/**
 * Quick actions, background side: keyboard shortcuts (`commands` in the
 * manifest) and Velum's items in the right-click menu. Both do what the popup
 * does for the current page: hide an element, pause or resume the site, open
 * the request log.
 *
 * Firefox for Android has neither API; everything here does nothing there.
 */
import { browser } from 'wxt/browser';
import { readMessages, type MessageKey } from '../i18n';
import { getPolicy } from '../storage/managed';
import { siteLocked } from '../storage/managed-core';
import { getSettings, getSites, pauseSite, resumeSite, type GlobalSettings } from '../storage/settings';
import { siteState } from '../storage/site-state';
import { clearBreakage } from './breakage';
import { webHostname } from './scopes';
import { injectZapper } from './zapper-client';

export const QUICK_ACTIONS = ['zap', 'pause', 'log'] as const;
export type QuickAction = (typeof QUICK_ACTIONS)[number];

const isQuickAction = (id: unknown): id is QuickAction => (QUICK_ACTIONS as readonly unknown[]).includes(id);

const MENU_TITLES: Record<QuickAction, MessageKey> = { zap: 'menu_zap', pause: 'menu_pause', log: 'menu_log' };

type Tab = Pick<Browser.tabs.Tab, 'id' | 'url'>;

/**
 * Pauses the site of a tab for good, or resumes it, then reloads the page.
 * `applied` resolves once the change has reached the rules and content scripts.
 */
async function togglePause(tabId: number, hostname: string, applied: () => Promise<void>): Promise<void> {
  const [sites, settings, policy] = await Promise.all([getSites(), getSettings(), getPolicy()]);
  if (siteLocked(policy, hostname, 'enabled')) return;
  if (siteState(sites, settings.defaultProfile, hostname).enabled) await pauseSite(hostname, 'always', tabId);
  else await resumeSite(hostname);
  await applied();
  // A reload to apply a change is no sign of a broken page.
  await clearBreakage(tabId);
  await browser.tabs.reload(tabId).catch(() => {});
}

async function run(action: QuickAction, tab: Tab | undefined, applied: () => Promise<void>): Promise<void> {
  const tabId = tab?.id;
  const hostname = webHostname(tab?.url);
  if (tabId === undefined) return;
  if (action === 'log') {
    await browser.tabs.create({ url: `${browser.runtime.getURL('/dashboard.html')}#/logger?tab=${tabId}` });
    return;
  }
  if (!hostname) return;
  if (action === 'pause') return togglePause(tabId, hostname, applied);
  const { locale, messages } = await readMessages((await getSettings()).language);
  const text = Object.fromEntries(Object.entries(messages).filter(([key]) => key.startsWith('zapper_')));
  await injectZapper(tabId, { locale, messages: text });
}

/** Registers the listeners; call while the background starts, so no event is missed. */
export function startQuickActions(applied: () => Promise<void>): void {
  browser.commands?.onCommand.addListener((command, tab) => {
    if (!isQuickAction(command)) return;
    void (async () => {
      const [active] = tab ? [tab] : await browser.tabs.query({ active: true, lastFocusedWindow: true });
      await run(command, active, applied);
    })();
  });
  browser.contextMenus?.onClicked.addListener((info, tab) => {
    if (isQuickAction(info.menuItemId)) void run(info.menuItemId, tab, applied);
  });
}

/** What the menu shows now, while this background lives: `<language>` or nothing. */
let shown: string | null = null;

/** Draws the right-click menu in the interface language, or removes it. */
export async function syncContextMenu(settings: Pick<GlobalSettings, 'contextMenu' | 'language'>): Promise<void> {
  const menus = browser.contextMenus;
  if (!menus) return;
  const wanted = settings.contextMenu ? settings.language : '';
  if (wanted === shown) return;
  const { messages } = await readMessages(settings.language);
  await menus.removeAll();
  if (settings.contextMenu) {
    for (const id of QUICK_ACTIONS) {
      // Velum's own pages and the browser's have nothing to hide or pause.
      menus.create({ id, title: messages[MENU_TITLES[id]] ?? id, contexts: ['all'], documentUrlPatterns: ['http://*/*', 'https://*/*'] });
    }
  }
  shown = wanted;
}
