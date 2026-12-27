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
import { listDescription, listGroupName, listName, tweakDescription, tweakGroupName, tweakTitle } from '@/src/lists/texts';
import { hasExceptions, hasUserHiding, PROFILES, type GlobalSettings, type SiteSettings, type Theme } from '@/src/storage/settings';
import type { LoggedTab } from '@/src/engine/request-log-client';
import { EMPTY_POLICY, listLocked, settingLocked, type Policy } from '@/src/storage/managed-core';
import { isAndroid } from '@/src/platform/ext';
import { NAV } from './routes';
import { t, type MessageKey } from '@/src/i18n';

export type Group = 'go' | 'actions' | 'settings' | 'tweaks' | 'lists' | 'sites' | 'log';

const GROUP_LABELS: Record<Group, MessageKey> = {
  go: 'cmd_group_go',
  actions: 'cmd_group_actions',
  settings: 'nav_settings',
  tweaks: 'nav_tweaks',
  lists: 'nav_lists',
  sites: 'nav_sites',
  log: 'nav_logger',
};

/** A group's heading in the interface language. */
export const groupLabel = (g: Group): string => t(GROUP_LABELS[g]);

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
  /** Set by the organisation's policy: shown with its state, but running it changes nothing. */
  locked?: boolean;
  run: () => unknown;
}

export interface PaletteData {
  settings: GlobalSettings;
  lists: Record<string, boolean>;
  sites: Record<string, SiteSettings>;
  tabs: LoggedTab[];
  /** The organisation's policy (`src/storage/managed-core.ts`); none when omitted. */
  policy?: Policy;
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

/** Switches from the Settings page, with the (English) words people may look for them by. */
const SWITCHES: { key: BooleanSetting; keywords: string[] }[] = [
  { key: 'autoReject', keywords: ['cookie banners', 'consent', 'gdpr', 'auto-reject'] },
  { key: 'cleanLinks', keywords: ['utm', 'fbclid', 'gclid', 'tracking parameters'] },
  { key: 'unwrapLinks', keywords: ['unwrap links', 'amp', 'redirectors'] },
  { key: 'gpc', keywords: ['gpc', 'sec-gpc', 'do not sell', 'do not track'] },
  // Firefox only: Chromium has no DNS API for extensions.
  ...(import.meta.env.FIREFOX ? [{ key: 'uncloakCname' as const, keywords: ['cname', 'cloaked trackers', 'dns'] }] : []),
  { key: 'blockPings', keywords: ['hyperlink auditing', 'ping', 'leak protection'] },
  { key: 'webrtcProxyOnly', keywords: ['ip leak', 'webrtc', 'leak protection'] },
  { key: 'clipboardGuard', keywords: ['clickfix', 'clipboard', 'malware', 'copied commands', 'scam'] },
  { key: 'filterUpdates', keywords: ['automatic updates', 'filter updates'] },
  { key: 'breakageHint', keywords: ['breakage hint', 'fix this site', 'broken page'] },
  { key: 'privacyReport', keywords: ['insights', 'privacy report', 'statistics', 'companies'] },
  { key: 'showBadgeCount', keywords: ['badge', 'counter'] },
  // Firefox for Android has no right-click menu.
  ...(isAndroid ? [] : [{ key: 'contextMenu' as const, keywords: ['right-click', 'context menu'] }]),
];

/** Settings and Site tweaks show some lists as switches; find them by those names too. */
const LIST_KEYWORDS: Record<string, string[]> = {
  'adguard-cookies': ['hide cookie banners', 'consent'],
};
for (const tw of TWEAKS) if (tw.list) (LIST_KEYWORDS[tw.list] ??= []).push(tw.title.toLowerCase(), 'site tweak', ...(tw.keywords ?? []));

const THEMES: { id: Theme; key: MessageKey }[] = [
  { id: 'system', key: 'theme_system' },
  { id: 'light', key: 'theme_light' },
  { id: 'dark', key: 'theme_dark' },
];

/** Short description of a site's own settings, as on the Sites page. */
export function siteSummary(s: SiteSettings): string {
  const parts = [s.enabled ? (PROFILES.find((p) => p.id === s.profile)?.label ?? t('site_default_level')) : t('site_paused')];
  if (hasExceptions(s)) parts.push(t('site_exceptions'));
  if (hasUserHiding(s)) parts.push(t('site_hidden_count', { count: s.hide!.length }));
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
export const SUGGESTED: readonly Group[] = ['go', 'actions'];

export function buildCommands(data: PaletteData, act: PaletteActions): Command[] {
  const { settings } = data;
  const policy = data.policy ?? EMPTY_POLICY;
  const managedHint = t('managed_note');
  const out: Command[] = [];

  for (const page of NAV) {
    out.push({
      id: `go:${page.id}`,
      group: 'go',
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
      group: 'actions',
      icon: 'refresh',
      title: t('cmd_check_updates'),
      hint: settings.filterUpdates ? undefined : t('cmd_check_updates_off'),
      keywords: ['update lists', 'refresh filters'],
      boost: 5,
      run: () => {
        act.go('lists');
        return act.checkUpdates();
      },
    },
    {
      id: 'action:setup',
      group: 'actions',
      icon: 'sparkle',
      title: t('cmd_setup'),
      keywords: ['welcome', 'onboarding', 'regional lists'],
      boost: 5,
      run: () => act.go('welcome'),
    },
    {
      id: 'action:backup',
      group: 'actions',
      icon: 'archive',
      title: t('cmd_backup'),
      hint: t('cmd_backup_hint'),
      keywords: ['export', 'import', 'backup file', 'restore', 'migrate', 'ublock origin', 'ubo'],
      boost: 5,
      run: () => act.go('settings?section=backup'),
    },
    {
      id: 'action:sync',
      group: 'actions',
      icon: 'cloud',
      title: t('cmd_sync'),
      hint: policy.allowSync ? t('cmd_sync_hint') : t('managed_sync_off'),
      keywords: ['sync', 'storage.sync', 'other devices', 'account'],
      boost: 5,
      run: () => act.go('settings?section=sync'),
    },
  );

  const levelLocked = settingLocked(policy, 'defaultProfile');
  for (const p of PROFILES) {
    const current = settings.defaultProfile === p.id;
    out.push({
      id: `level:${p.id}`,
      group: 'settings',
      icon: 'shield',
      title: t('cmd_default_level', { level: p.label }),
      hint: levelLocked ? managedHint : p.hint,
      locked: levelLocked,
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
      group: 'settings',
      icon: 'sliders',
      title: t(`cmd_switch_${s.key}` as MessageKey),
      hint: settingLocked(policy, s.key) ? managedHint : t(`cmd_switch_${s.key}_hint` as MessageKey),
      locked: settingLocked(policy, s.key),
      keywords: s.keywords,
      state: on ? 'on' : 'off',
      keepOpen: true,
      run: () => act.saveSettings({ [s.key]: !on }),
    });
  }

  for (const theme of THEMES) {
    const current = settings.theme === theme.id;
    out.push({
      id: `theme:${theme.id}`,
      group: 'settings',
      icon: 'layout',
      title: t('cmd_theme', { theme: t(theme.key) }),
      keywords: ['appearance', 'dark mode', 'light mode', 'colours'],
      state: current ? 'current' : undefined,
      keepOpen: true,
      run: () => (current ? undefined : act.saveSettings({ theme: theme.id })),
    });
  }

  // List tweaks are the filter-list commands below, found by the tweak's name too.
  for (const tw of TWEAKS) {
    if (tw.list) continue;
    const on = settings.tweaks.includes(tw.id);
    const group = TWEAK_GROUPS.find((g) => g.id === tw.group)!;
    out.push({
      id: `tweak:${tw.id}`,
      group: 'tweaks',
      icon: 'wand',
      title: group.hosts.length ? `${tweakGroupName(group)}: ${tweakTitle(tw)}` : tweakTitle(tw),
      hint: tweakDescription(tw),
      // English titles too, so the palette finds a tweak by either name.
      keywords: ['site tweak', group.name, tw.title, ...(tw.keywords ?? [])],
      state: on ? 'on' : 'off',
      keepOpen: true,
      run: () => act.saveSettings({ tweaks: withTweak(settings.tweaks, tw.id, !on) }),
    });
  }

  for (const list of CATALOG) {
    const on = isEnabled(list.id, data.lists);
    out.push({
      id: `list:${list.id}`,
      group: 'lists',
      icon: 'list',
      title: listName(list),
      hint: listLocked(policy, list.id) ? managedHint : `${listGroupName(list.category)} · ${listDescription(list)}`,
      locked: listLocked(policy, list.id),
      keywords: [
        list.name,
        CATEGORY_LABELS[list.category],
        listGroupName(list.category),
        ...(LIST_KEYWORDS[list.id] ?? []),
        ...TWEAKS.filter((tw) => tw.list === list.id).map((tw) => tweakTitle(tw).toLowerCase()),
        ...(list.languages ?? []),
        'filter list',
      ],
      state: on ? 'on' : 'off',
      keepOpen: true,
      run: () => act.setList(list.id, !on),
    });
  }

  for (const [host, s] of Object.entries(data.sites).sort(([a], [b]) => a.localeCompare(b))) {
    out.push({
      id: `site:${host}`,
      group: 'sites',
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
      group: 'log',
      icon: 'activity',
      title: tab.title,
      hint: host || tab.url,
      keywords: [host, 'request log'].filter(Boolean),
      run: () => act.go(`logger?tab=${tab.tabId}`),
    });
  }

  return out;
}
