import type { IconName } from '@/src/ui/components/Icon.svelte';

export type Route = 'overview' | 'insights' | 'welcome' | 'report' | 'lists' | 'tweaks' | 'sites' | 'rules' | 'logger' | 'settings';

/** Dashboard sections, in sidebar order. */
export const NAV: { id: Route; label: string; icon: IconName; keywords: string[] }[] = [
  { id: 'overview', label: 'Overview', icon: 'layout', keywords: ['home', 'statistics', 'blocked'] },
  { id: 'insights', label: 'Privacy report', icon: 'chart', keywords: ['insights', 'companies', 'trackers', 'weekly', 'statistics'] },
  { id: 'lists', label: 'Filter lists', icon: 'list', keywords: ['rulesets', 'subscriptions', 'updates'] },
  { id: 'tweaks', label: 'Site tweaks', icon: 'wand', keywords: ['annoyances', 'youtube shorts', 'autoplay', 'notifications', 'distractions'] },
  { id: 'sites', label: 'Sites', icon: 'globe', keywords: ['exceptions', 'paused', 'allowlist', 'hidden elements'] },
  { id: 'rules', label: 'My filters', icon: 'code', keywords: ['custom filters', 'user rules', 'subscriptions', 'editor'] },
  { id: 'logger', label: 'Request log', icon: 'activity', keywords: ['logger', 'timeline', 'requests', 'on this page'] },
  { id: 'settings', label: 'Settings', icon: 'sliders', keywords: ['preferences', 'options'] },
];
