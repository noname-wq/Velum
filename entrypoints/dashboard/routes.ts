import type { IconName } from '@/src/ui/components/Icon.svelte';
import { t, type MessageKey } from '@/src/i18n';

export type Route = 'overview' | 'insights' | 'welcome' | 'report' | 'lists' | 'tweaks' | 'sites' | 'rules' | 'logger' | 'settings';

const nav = (id: Route, key: MessageKey, icon: IconName, keywords: string[]) => ({
  id,
  icon,
  keywords,
  /** Read when shown: the module loads before the interface language. */
  get label() {
    return t(key);
  },
});

/** Dashboard sections, in sidebar order. Keywords stay English: they are extra search words. */
export const NAV: { id: Route; label: string; icon: IconName; keywords: string[] }[] = [
  nav('overview', 'nav_overview', 'layout', ['home', 'statistics', 'blocked']),
  nav('insights', 'nav_insights', 'chart', ['insights', 'companies', 'trackers', 'weekly', 'statistics']),
  nav('lists', 'nav_lists', 'list', ['rulesets', 'subscriptions', 'updates']),
  nav('tweaks', 'nav_tweaks', 'wand', ['annoyances', 'youtube shorts', 'autoplay', 'notifications', 'distractions']),
  nav('sites', 'nav_sites', 'globe', ['exceptions', 'paused', 'allowlist', 'hidden elements']),
  nav('rules', 'my_filters', 'code', ['custom filters', 'user rules', 'subscriptions', 'editor']),
  nav('logger', 'nav_logger', 'activity', ['logger', 'timeline', 'requests', 'on this page']),
  nav('settings', 'nav_settings', 'sliders', ['preferences', 'options']),
];
