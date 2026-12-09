<script lang="ts">
  import { onMount } from 'svelte';
  import Logo from '@/src/ui/components/Logo.svelte';
  import Icon, { type IconName } from '@/src/ui/components/Icon.svelte';
  import Overview from './pages/Overview.svelte';
  import Lists from './pages/Lists.svelte';
  import Sites from './pages/Sites.svelte';
  import Settings from './pages/Settings.svelte';
  import RequestLog from './pages/RequestLog.svelte';
  import ComingSoon from './pages/ComingSoon.svelte';
  import { applyTheme, getSettings } from '@/src/storage/settings';
  import { kv, versionLabel } from '@/src/platform/ext';

  type Route = 'overview' | 'welcome' | 'lists' | 'sites' | 'rules' | 'logger' | 'settings';

  const NAV: { id: Route; label: string; icon: IconName; soon?: boolean }[] = [
    { id: 'overview', label: 'Overview', icon: 'layout' },
    { id: 'lists', label: 'Filter lists', icon: 'list' },
    { id: 'sites', label: 'Sites', icon: 'globe' },
    { id: 'rules', label: 'My rules', icon: 'code', soon: true },
    { id: 'logger', label: 'Request log', icon: 'activity' },
    { id: 'settings', label: 'Settings', icon: 'sliders' },
  ];

  // `#/<route>?<params>`, e.g. `#/logger?tab=12`.
  const readHash = () => {
    const [path = '', search = ''] = location.hash.replace(/^#\/?/, '').split('?', 2);
    return { path: path as Route, params: new URLSearchParams(search) };
  };
  const readRoute = (): Route => {
    const r = readHash().path;
    return r === 'welcome' || NAV.some((n) => n.id === r) ? r : 'overview';
  };
  const readTab = (): number | null => {
    const tab = Number(readHash().params.get('tab'));
    return Number.isInteger(tab) && tab > 0 ? tab : null;
  };

  let route = $state<Route>(readRoute());
  let logTab = $state<number | null>(readTab());

  onMount(() => {
    const onHash = () => {
      route = readRoute();
      logTab = readTab();
    };
    window.addEventListener('hashchange', onHash);
    void getSettings().then((s) => applyTheme(s.theme));
    const unwatch = kv.watch(() => void getSettings().then((s) => applyTheme(s.theme)));
    return () => {
      window.removeEventListener('hashchange', onHash);
      unwatch();
    };
  });

  const active = (id: Route) => route === id || (id === 'overview' && route === 'welcome');
</script>

<div class="flex min-h-screen bg-bg text-fg">
  <aside class="sticky top-0 flex h-screen w-60 shrink-0 flex-col border-r border-line bg-surface px-3 py-5">
    <div class="flex items-center gap-2.5 px-2">
      <Logo size={30} />
      <div>
        <div class="text-[15px] leading-tight font-semibold tracking-tight">Velum</div>
        <div class="text-[11px] text-subtle">{versionLabel()}</div>
      </div>
    </div>

    <nav class="mt-7 flex flex-col gap-0.5" aria-label="Sections">
      {#each NAV as item (item.id)}
        <a
          href="#/{item.id}"
          aria-current={active(item.id) ? 'page' : undefined}
          class={[
            'flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13.5px] font-medium transition-colors',
            active(item.id) ? 'bg-brand-soft text-brand' : 'text-muted hover:bg-surface-2 hover:text-fg',
          ]}
        >
          <Icon name={item.icon} size={17} />
          <span class="flex-1">{item.label}</span>
          {#if item.soon}
            <span class="rounded bg-surface-3 px-1.5 py-px text-[10px] font-medium text-subtle">Soon</span>
          {/if}
        </a>
      {/each}
    </nav>

    <div class="mt-auto rounded-xl bg-surface-2 p-3 text-[12px] leading-relaxed text-muted ring-1 ring-line ring-inset">
      <div class="mb-1 flex items-center gap-1.5 font-semibold text-fg">
        <Icon name="shield" size={14} /> Private by design
      </div>
      No telemetry, no accounts, no “acceptable ads”. Everything stays in your browser.
    </div>
  </aside>

  <main class="min-w-0 flex-1 px-10 py-8">
    <div class="mx-auto max-w-5xl">
      {#if route === 'overview' || route === 'welcome'}
        <Overview welcome={route === 'welcome'} />
      {:else if route === 'lists'}
        <Lists />
      {:else if route === 'sites'}
        <Sites />
      {:else if route === 'settings'}
        <Settings />
      {:else if route === 'rules'}
        <ComingSoon
          title="My rules"
          icon="code"
          text="A rule editor with syntax highlighting, linting and a live “test on this page” preview."
        />
      {:else if route === 'logger'}
        {#key logTab}<RequestLog tabId={logTab} />{/key}
      {/if}
    </div>
  </main>
</div>
