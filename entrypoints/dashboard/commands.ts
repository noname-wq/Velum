/**
 * What the command palette (Ctrl+K) offers: dashboard sections, settings,
 * filter lists, sites with their own settings and tabs with a request log.
 * Built from a snapshot of storage each time the palette opens or storage
 * changes; running a command goes through the same storage helpers as the
 * pages, so the background reacts exactly as it does to the pages.
 */
import type { IconName } from '@/src/ui/components/Icon.svelte';
import type { Searchable } from '@/src/ui/palette';
import { CATALOG, CATEGORY_LABELS } from '@/src/lists/catalog';
import { isEnabled } from '@/src/lists/state';
import { TWEAK_GROUPS, TWEAKS, withTweak } from '@/src/lists/tweaks';
import { hasExceptions, hasUserHiding, PROFILES, type GlobalSettings, type SiteSettings, type Theme } from '@/src/storage/settings';
import type { LoggedTab } from '@/src/engine/request-log-client';
import { NAV } from './routes';

export type Group = 'Go to' | 'Actions' | 'Settings' | 'Site tweaks' | 'Filter lists' | 'Sites' | 'Request log';

export interface Command extends Searchable {
  id: string;
  group: Group;
  icon: IconName;
  /** Secondary text: what a setting does, a list's category, a tab's address. */
  hint?: string;
  /** Switches show their state; choices mark the current one. */
  state?: 'on' | 'off' | 'current';
  /** Switches and choices keep the palette open, so the new state shows. */
  keepOpen?: boolean;
  run: () => unknown;
}

export interface PaletteData {
  settings: GlobalSettings;
  lists: Record<string, boolean>;
  sites: Record<string, SiteSettings>;
  tabs: LoggedTab[];
}

export interface PaletteActions {
  /** Opens a dashboard route, e.g. `sites?host=example.com`. */
  go: (route: string) => void;
  saveSettings: (patch: Partial<GlobalSettings>) => unknown;
  setList: (id: string, enabled: boolean) => unknown;
  checkUpdates: () => unknown;
}

type BooleanSetting = {
  [K in keyof GlobalSettings]: GlobalSettings[K] extends boolean ? K : never;
}[keyof GlobalSettings];

/** Switches from the Settings page, with the words people may look for them by. */
const SWITCHES: { key: BooleanSetting; title: string; hint: string; keywords: string[] }[] = [
  { key: 'autoReject', title: 'Reject cookies automatically', hint: 'Answer cookie banners with “reject all”', keywords: ['cookie banners', 'consent', 'gdpr', 'auto-reject'] },
  { key: 'cleanLinks', title: 'Clean links', hint: 'Remove tracking tags from addresses', keywords: ['utm', 'fbclid', 'gclid', 'tracking parameters'] },
  { key: 'unwrapLinks', title: 'Skip tracking redirects', hint: 'Open the destination of redirect links directly', keywords: ['unwrap links', 'amp', 'redirectors'] },
  { key: 'gpc', title: 'Send Global Privacy Control', hint: 'Tell sites not to sell or share your data', keywords: ['gpc', 'sec-gpc', 'do not sell', 'do not track'] },
  { key: 'blockPings', title: 'Block link-click pings', hint: 'Turn hyperlink auditing off', keywords: ['hyperlink auditing', 'ping', 'leak protection'] },
  { key: 'webrtcProxyOnly', title: 'Keep WebRTC behind your proxy', hint: 'Stop real-time features from revealing your IP address', keywords: ['ip leak', 'webrtc', 'leak protection'] },
  { key: 'filterUpdates', title: 'Update filters between releases', hint: 'Check daily for signed list updates', keywords: ['automatic updates', 'filter updates'] },
  { key: 'breakageHint', title: 'Suggest a fix when a page looks broken', hint: 'Notice reloads and script errors on this device', keywords: ['breakage hint', 'fix this site', 'broken page'] },
  { key: 'privacyReport', title: 'Keep a privacy report', hint: 'Count blocked trackers by company on this device', keywords: ['insights', 'privacy report', 'statistics', 'companies'] },
  { key: 'showBadgeCount', title: 'Show count on toolbar icon', hint: 'Requests blocked on the current page', keywords: ['badge', 'counter'] },
];

/** Settings and Site tweaks show some lists as switches; find them by those names too. */
const LIST_KEYWORDS: Record<string, string[]> = {
  'adguard-cookies': ['hide cookie banners', 'consent'],
};
for (const t of TWEAKS) if (t.list) (LIST_KEYWORDS[t.list] ??= []).push(t.title.toLowerCase(), 'site tweak', ...(t.keywords ?? []));

const THEMES: { id: Theme; label: string }[] = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

/** Short description of a site's own settings, as on the Sites page. */
export function siteSummary(s: SiteSettings): string {
  const parts = [s.enabled ? (PROFILES.find((p) => p.id === s.profile)?.label ?? 'Default level') : 'Paused'];
  if (hasExceptions(s)) parts.push('exceptions');
  if (hasUserHiding(s)) parts.push(`${s.hide!.length} hidden`);
  return parts.join(' · ');
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

/** Starting suggestions shown before the user types. */
export const SUGGESTED: readonly Group[] = ['Go to', 'Actions'];

export function buildCommands(data: PaletteData, act: PaletteActions): Command[] {
  const { settings } = data;
  const out: Command[] = [];

  for (const page of NAV) {
    out.push({
      id: `go:${page.id}`,
      group: 'Go to',
      icon: page.icon,
      title: page.label,
      keywords: page.keywords,
      boost: 10,
      run: () => act.go(page.id),
    });
  }

  out.push(
    {
      id: 'action:updates',
      group: 'Actions',
      icon: 'refresh',
      title: 'Check for filter updates',
      hint: settings.filterUpdates ? undefined : 'Filter updates are off',
      keywords: ['update lists', 'refresh filters'],
      boost: 5,
      run: () => {
        act.go('lists');
        return act.checkUpdates();
      },
    },
    {
      id: 'action:setup',
      group: 'Actions',
      icon: 'sparkle',
      title: 'Run first-run setup again',
      keywords: ['welcome', 'onboarding', 'regional lists'],
      boost: 5,
      run: () => act.go('welcome'),
    },
    {
      id: 'action:backup',
      group: 'Actions',
      icon: 'archive',
      title: 'Back up or restore settings',
      hint: 'Save your settings to a file, or load them from one',
      keywords: ['export', 'import', 'backup file', 'restore', 'migrate'],
      boost: 5,
      run: () => act.go('settings?section=backup'),
    },
    {
      id: 'action:sync',
      group: 'Actions',
      icon: 'cloud',
      title: 'Sync settings across browsers',
      hint: 'Through your browser account',
      keywords: ['sync', 'storage.sync', 'other devices', 'account'],
      boost: 5,
      run: () => act.go('settings?section=sync'),
    },
  );

  for (const p of PROFILES) {
    const current = settings.defaultProfile === p.id;
    out.push({
      id: `level:${p.id}`,
      group: 'Settings',
      icon: 'shield',
      title: `Default protection level: ${p.label}`,
      hint: p.hint,
      keywords: ['profile', 'strictness'],
      state: current ? 'current' : undefined,
      keepOpen: true,
      run: () => (current ? undefined : act.saveSettings({ defaultProfile: p.id })),
    });
  }

  for (const s of SWITCHES) {
    const on = settings[s.key];
    out.push({
      id: `setting:${s.key}`,
      group: 'Settings',
      icon: 'sliders',
      title: s.title,
      hint: s.hint,
      keywords: s.keywords,
      state: on ? 'on' : 'off',
      keepOpen: true,
      run: () => act.saveSettings({ [s.key]: !on }),
    });
  }

  for (const t of THEMES) {
    const current = settings.theme === t.id;
    out.push({
      id: `theme:${t.id}`,
      group: 'Settings',
      icon: 'layout',
      title: `Theme: ${t.label}`,
      keywords: ['appearance', 'dark mode', 'light mode', 'colours'],
      state: current ? 'current' : undefined,
      keepOpen: true,
      run: () => (current ? undefined : act.saveSettings({ theme: t.id })),
    });
  }

  // List tweaks are the filter-list commands below, found by the tweak's name too.
  for (const t of TWEAKS) {
    if (t.list) continue;
    const on = settings.tweaks.includes(t.id);
    const group = TWEAK_GROUPS.find((g) => g.id === t.group)!;
    out.push({
      id: `tweak:${t.id}`,
      group: 'Site tweaks',
      icon: 'wand',
      title: group.hosts.length ? `${group.name}: ${t.title}` : t.title,
      hint: t.description,
      keywords: ['site tweak', group.name, ...(t.keywords ?? [])],
      state: on ? 'on' : 'off',
      keepOpen: true,
      run: () => act.saveSettings({ tweaks: withTweak(settings.tweaks, t.id, !on) }),
    });
  }

  for (const list of CATALOG) {
    const on = isEnabled(list.id, data.lists);
    out.push({
      id: `list:${list.id}`,
      group: 'Filter lists',
      icon: 'list',
      title: list.name,
      hint: `${CATEGORY_LABELS[list.category]} · ${list.description}`,
      keywords: [CATEGORY_LABELS[list.category], ...(LIST_KEYWORDS[list.id] ?? []), ...(list.languages ?? []), 'filter list'],
      state: on ? 'on' : 'off',
      keepOpen: true,
      run: () => act.setList(list.id, !on),
    });
  }

  for (const [host, s] of Object.entries(data.sites).sort(([a], [b]) => a.localeCompare(b))) {
    out.push({
      id: `site:${host}`,
      group: 'Sites',
      icon: 'globe',
      title: host,
      hint: siteSummary(s),
      keywords: ['site'],
      run: () => act.go(`sites?host=${encodeURIComponent(host)}`),
    });
  }

  for (const tab of data.tabs) {
    const host = hostOf(tab.url);
    out.push({
      id: `tab:${tab.tabId}`,
      group: 'Request log',
      icon: 'activity',
      title: tab.title,
      hint: host || tab.url,
      keywords: [host, 'request log'].filter(Boolean),
      run: () => act.go(`logger?tab=${tab.tabId}`),
    });
  }

  return out;
}
