<script lang="ts">
  /**
   * DevTools panel: the request log of the inspected tab. Same view and data as
   * the dashboard's request log; only the tab is fixed. Follows the DevTools
   * theme rather than Velum's, so it matches the panels around it.
   */
  import { onMount } from 'svelte';
  import { browser } from 'wxt/browser';
  import Logo from '@/src/ui/components/Logo.svelte';
  import Icon from '@/src/ui/components/Icon.svelte';
  import RequestLogView from '@/src/ui/request-log/RequestLogView.svelte';
  import { ask, loggedTabs } from '@/src/engine/request-log-client';
  import { logRelay } from '@/src/engine/request-log-relay-core';
  import { isExtension } from '@/src/platform/ext';
  import { t } from '@/src/i18n';

  const devtools = isExtension ? browser.devtools : undefined;
  // Opened outside DevTools (end-to-end tests): the tab comes from `?tab=<id>`.
  const queryTab = Number(new URLSearchParams(location.search).get('tab')) || null;
  let tabId = $state<number | null>(devtools?.inspectedWindow.tabId ?? queryTab);
  let ready = $state(Boolean(devtools) || (isExtension && queryTab !== null));

  const setTheme = (name: string) => (document.documentElement.dataset.theme = name === 'dark' ? 'dark' : 'light');

  onMount(() => {
    if (devtools) {
      setTheme(devtools.panels.themeName);
      // Chromium: `onThemeChanged` exists from Chrome 128; the panel reloads on older versions.
      const onTheme = (devtools.panels as { onThemeChanged?: { addListener(fn: (name: string) => void): void; removeListener(fn: (name: string) => void): void } }).onThemeChanged;
      onTheme?.addListener(setTheme);
      return () => onTheme?.removeListener(setTheme);
    }
    // Design preview and tests: the system theme; the preview shows the demo tab.
    setTheme(matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'default');
    if (ready) return;
    void loggedTabs().then((tabs) => {
      tabId = tabs[0]?.tabId ?? null;
      ready = true;
    });
  });

  const reload = () => devtools?.inspectedWindow.reload({});
  const openDashboard = () => {
    if (tabId === null) return;
    // Firefox's DevTools pages have no `tabs`: the background opens it.
    if (logRelay()) void ask({ type: 'log:dashboard', tabId });
    else void browser.tabs.create({ url: browser.runtime.getURL(`/dashboard.html#/logger?tab=${tabId}` as '/') });
  };
</script>

<div class="mx-auto max-w-6xl p-3">
  <header class="mb-3 flex items-center justify-between gap-3">
    <div class="flex items-center gap-2 text-[13px] font-semibold"><Logo size={18} />{t('nav_logger')}</div>
    {#if isExtension && tabId !== null}
      <button
        type="button"
        onclick={openDashboard}
        class="flex items-center gap-1.5 rounded-lg px-2 py-1 text-[12px] text-muted transition-colors hover:bg-surface-2 hover:text-fg"
      >
        <Icon name="external" size={13} />{t('log_open_dashboard')}
      </button>
    {/if}
  </header>
  {#if ready}
    {#key tabId}<RequestLogView {tabId} inspected onreload={devtools ? reload : undefined} />{/key}
  {/if}
</div>
