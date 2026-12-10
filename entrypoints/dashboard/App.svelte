<script lang="ts">
  import { onMount } from 'svelte';
  import Logo from '@/src/ui/components/Logo.svelte';
  import Icon from '@/src/ui/components/Icon.svelte';
  import Overview from './pages/Overview.svelte';
  import Insights from './pages/Insights.svelte';
  import Lists from './pages/Lists.svelte';
  import Tweaks from './pages/Tweaks.svelte';
  import Sites from './pages/Sites.svelte';
  import Settings from './pages/Settings.svelte';
  import RequestLog from './pages/RequestLog.svelte';
  import MyFilters from './pages/MyFilters.svelte';
  import Welcome from './pages/Welcome.svelte';
  import Report from './pages/Report.svelte';
  import { parseReportRoute } from '@/src/engine/report-core';
  import CommandPalette from './CommandPalette.svelte';
  import { NAV, type Route } from './routes';
  import { applyTheme, getSettings } from '@/src/storage/settings';
  import { kv, versionLabel } from '@/src/platform/ext';
  import { t } from '@/src/i18n';

  // `#/<route>?<params>`, e.g. `#/logger?tab=12`.
  const readHash = () => {
    const [path = '', search = ''] = location.hash.replace(/^#\/?/, '').split('?', 2);
    return { path: path as Route, params: new URLSearchParams(search) };
  };
  const readRoute = (): Route => {
    const r = readHash().path;
    return r === 'welcome' || r === 'report' || NAV.some((n) => n.id === r) ? r : 'overview';
  };
  const readTab = (): number | null => {
    const tab = Number(readHash().params.get('tab'));
    return Number.isInteger(tab) && tab > 0 ? tab : null;
  };

  const readHost = (): string | null => readHash().params.get('host');
  /** A part of a page to scroll to, e.g. `#/settings?section=backup`. */
  const readSection = (): string | null => readHash().params.get('section');

  let route = $state<Route>(readRoute());
  let logTab = $state<number | null>(readTab());
  let siteHost = $state<string | null>(readHost());
  let section = $state<string | null>(readSection());
  let paletteOpen = $state(false);
  /** The sections menu on narrow screens. */
  let navOpen = $state(false);
  const isMac = /mac/i.test(navigator.platform);

  onMount(() => {
    const onHash = () => {
      route = readRoute();
      logTab = readTab();
      siteHost = readHost();
      section = readSection();
      navOpen = false;
    };
    window.addEventListener('hashchange', onHash);
    void getSettings().then((s) => applyTheme(s.theme));
    // Texts are read once at startup: a new interface language reloads the page.
    let language: string | null = null;
    void getSettings().then((s) => (language = s.language));
    const unwatch = kv.watch(
      () =>
        void getSettings().then((s) => {
          applyTheme(s.theme);
          if (language !== null && s.language !== language) location.reload();
        }),
    );
    return () => {
      window.removeEventListener('hashchange', onHash);
      unwatch();
    };
  });

  const active = (id: Route) => route === id;
</script>

<div class="min-h-screen bg-bg text-fg md:flex">
  <!-- A sidebar on wide screens; on phones and narrow windows a bar with the sections behind a menu. -->
  <aside
    class="top-0 z-30 flex flex-col border-b border-line bg-surface px-3 py-2.5 md:sticky md:h-screen md:w-60 md:shrink-0 md:border-r md:border-b-0 md:py-5"
  >
    <div class="flex items-center gap-2.5 px-2">
      <Logo size={30} />
      <div class="flex-1">
        <div class="text-[15px] leading-tight font-semibold tracking-tight">Velum</div>
        <div class="text-[11px] text-subtle">{versionLabel()}</div>
      </div>
      <button
        type="button"
        onclick={() => (paletteOpen = true)}
        aria-label={t('dash_search')}
        class="grid size-10 place-items-center rounded-lg text-muted hover:bg-surface-2 hover:text-fg md:hidden"
      >
        <Icon name="search" size={19} />
      </button>
      <button
        type="button"
        onclick={() => (navOpen = !navOpen)}
        aria-label={t('dash_sections')}
        aria-expanded={navOpen}
        aria-controls="dash-nav"
        class="grid size-10 place-items-center rounded-lg text-muted hover:bg-surface-2 hover:text-fg md:hidden"
      >
        <Icon name={navOpen ? 'x' : 'menu'} size={20} />
      </button>
    </div>

    <button
      type="button"
      onclick={() => (paletteOpen = true)}
      aria-keyshortcuts={isMac ? 'Meta+K' : 'Control+K'}
      class="mt-6 hidden items-center gap-2 rounded-lg bg-surface-2 px-2.5 py-2 text-left text-[13px] text-subtle ring-1 ring-line transition-colors ring-inset hover:text-muted md:flex"
    >
      <Icon name="search" size={15} />
      <span class="flex-1">{t('dash_search')}</span>
      <kbd class="rounded bg-surface px-1.5 py-px font-sans text-[11px] ring-1 ring-line ring-inset">{isMac ? '⌘K' : 'Ctrl K'}</kbd>
    </button>

    <nav
      id="dash-nav"
      class={['mt-2 flex-col gap-0.5 pb-1 md:mt-4 md:flex md:pb-0', navOpen ? 'flex' : 'hidden']}
      aria-label={t('dash_sections')}
    >
      {#each NAV as item (item.id)}
        <a
          href="#/{item.id}"
          onclick={() => (navOpen = false)}
          aria-current={active(item.id) ? 'page' : undefined}
          class={[
            'flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13.5px] font-medium transition-colors mobile:py-3 mobile:text-[15px]',
            active(item.id) ? 'bg-brand-soft text-brand' : 'text-muted hover:bg-surface-2 hover:text-fg',
          ]}
        >
          <Icon name={item.icon} size={17} />
          <span class="flex-1">{item.label}</span>
        </a>
      {/each}
    </nav>

    <div class="mt-auto hidden rounded-xl bg-surface-2 p-3 text-[12px] leading-relaxed text-muted ring-1 ring-line ring-inset md:block">
      <div class="mb-1 flex items-center gap-1.5 font-semibold text-fg">
        <Icon name="shield" size={14} /> {t('dash_private_title')}
      </div>
      {t('dash_private_body')}
    </div>
  </aside>

  <main class="min-w-0 flex-1 px-4 py-5 md:px-10 md:py-8">
    <div class="mx-auto max-w-5xl">
      {#if route === 'welcome'}
        <Welcome />
      {:else if route === 'report'}
        {#key location.hash}<Report request={parseReportRoute(readHash().params)} />{/key}
      {:else if route === 'overview'}
        <Overview />
      {:else if route === 'insights'}
        <Insights />
      {:else if route === 'lists'}
        <Lists />
      {:else if route === 'tweaks'}
        <Tweaks {section} />
      {:else if route === 'sites'}
        {#key siteHost}<Sites focusHost={siteHost} />{/key}
      {:else if route === 'settings'}
        <Settings {section} />
      {:else if route === 'rules'}
        <MyFilters />
      {:else if route === 'logger'}
        {#key logTab}<RequestLog tabId={logTab} />{/key}
      {/if}
    </div>
  </main>
</div>

<CommandPalette bind:open={paletteOpen} />
