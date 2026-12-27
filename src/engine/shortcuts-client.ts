/** Keyboard shortcuts for the Settings page: the keys in effect and the browser's page to change them. */
import { browser } from 'wxt/browser';
import type { MessageKey } from '../i18n';
import { isExtension } from '../platform/ext';

export interface Shortcut {
  id: string;
  title: MessageKey;
  /** As the browser writes it (`Alt+Shift+Z`); empty when none is set. */
  keys: string;
}

const TITLES: Record<string, MessageKey> = {
  _execute_action: 'settings_shortcuts_open_popup',
  _execute_browser_action: 'settings_shortcuts_open_popup',
  zap: 'menu_zap',
  pause: 'menu_pause',
  log: 'menu_log',
};
const ORDER = Object.keys(TITLES);

export async function readShortcuts(): Promise<Shortcut[]> {
  const commands = isExtension
    ? ((await browser.commands?.getAll()) ?? [])
    : [{ name: '_execute_action', shortcut: 'Alt+Shift+V' }, { name: 'zap', shortcut: 'Alt+Shift+Z' }, { name: 'pause', shortcut: 'Alt+Shift+P' }, { name: 'log' }];
  return commands
    .filter((c) => c.name && Object.hasOwn(TITLES, c.name))
    .sort((a, b) => ORDER.indexOf(a.name!) - ORDER.indexOf(b.name!))
    .map((c) => ({ id: c.name!, title: TITLES[c.name!]!, keys: c.shortcut ?? '' }));
}

/** Opens the browser's shortcut page; false when the user has to find it (Firefox before 137). */
export async function openShortcutSettings(): Promise<boolean> {
  if (!isExtension) return true;
  if (!import.meta.env.FIREFOX) {
    await browser.tabs.create({ url: 'chrome://extensions/shortcuts' });
    return true;
  }
  const { openShortcutSettings: open } = browser.commands as { openShortcutSettings?: () => Promise<void> };
  if (!open) return false;
  return open.call(browser.commands).then(() => true, () => false);
}
