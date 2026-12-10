<script lang="ts">
  import { onMount } from 'svelte';
  import PageHeader from './PageHeader.svelte';
  import Icon, { type IconName } from '@/src/ui/components/Icon.svelte';
  import AnimatedNumber from '@/src/ui/components/AnimatedNumber.svelte';
  import { getSettings, updateSettings, DEFAULT_SETTINGS } from '@/src/storage/settings';
  import { kv } from '@/src/platform/ext';
  import { clearInsights, getInsights } from '@/src/engine/insights-client';
  import { INSIGHTS_KEY, KEEP_DAYS, summarizeWeek, type Insights, type WeekSummary } from '@/src/engine/insights-core';
  import { ENTITIES } from '@/src/lists/entities';

  /** Companies shown before “Show all”. */
  const TOP = 12;

  let enabled = $state(DEFAULT_SETTINGS.privacyReport);
  let data = $state.raw<Insights | null>(null);
  let loaded = $state(false);
  let showAll = $state(false);
  let confirming = $state(false);

  async function load() {
    const [settings, insights] = await Promise.all([getSettings(), getInsights()]);
    enabled = settings.privacyReport;
    data = insights;
    loaded = true;
  }

  onMount(() => {
    void load();
    return kv.watch((changes) => {
      if (INSIGHTS_KEY in changes || 'settings' in changes) void load();
    });
  });

  const week = $derived<WeekSummary | null>(data ? summarizeWeek(data, ENTITIES, Date.now()) : null);
  const companies = $derived(week?.companies ?? []);
  const shown = $derived(showAll ? companies : companies.slice(0, TOP));
  const maxSites = $derived(Math.max(1, ...companies.map((c) => c.sites)));
  const maxDay = $derived(Math.max(1, ...(week?.days.map((d) => d.blocked) ?? [])));
  const knownCount = $derived(companies.filter((c) => c.known).length);

  const change = $derived.by(() => {
    if (!week || week.previousBlocked === null || week.previousBlocked === 0) return null;
    return Math.round(((week.blocked - week.previousBlocked) / week.previousBlocked) * 100);
  });

  const mb = (n: number) => (n >= 1024 ? `${(n / 1024).toFixed(1)} GB` : `${n.toFixed(n < 10 ? 1 : 0)} MB`);
  const loadTime = (min: number) => (min < 1 ? `${Math.max(1, Math.round(min * 60))} s` : `${Math.round(min)} min`);
  const weekday = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short' });
  const longDate = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { dateStyle: 'medium' });
  const since = $derived(data ? new Date(data.since).toLocaleDateString(undefined, { dateStyle: 'long' }) : '');

  const cards = $derived<{ label: string; value: number; icon: IconName; tone: string; fmt?: (n: number) => string }[]>(
    week
      ? [
          { label: 'Tracking requests blocked', value: week.blocked, icon: 'shield', tone: 'text-brand bg-brand-soft' },
          { label: 'Companies stopped', value: knownCount, icon: 'eyeOff', tone: 'text-cat-trackers bg-surface-2' },
          { label: 'Sites where they tried', value: week.sites, icon: 'globe', tone: 'text-cat-ads bg-brand-soft' },
          { label: 'Data saved', value: week.savedMb, icon: 'chart', tone: 'text-ok bg-ok-soft', fmt: mb },
        ]
      : [],
  );

  async function clear() {
    confirming = false;
    await clearInsights();
    await load();
  }
</script>

<PageHeader title="Privacy report" subtitle="Who tried to follow you in the last seven days. Counted on this device only.">
  {#snippet actions()}
    {#if enabled && data}
      {#if confirming}
        <span class="text-[13px] text-muted">Delete the report?</span>
        <button
          type="button"
          onclick={clear}
          class="rounded-xl bg-off px-3.5 py-1.5 text-[13px] font-medium text-on-brand transition-colors hover:opacity-90"
        >Delete</button>
        <button
          type="button"
          onclick={() => (confirming = false)}
          class="rounded-xl px-3.5 py-1.5 text-[13px] font-medium text-muted ring-1 ring-line transition-colors ring-inset hover:text-fg"
        >Cancel</button>
      {:else}
        <button
          type="button"
          onclick={() => (confirming = true)}
          class="rounded-xl px-3.5 py-1.5 text-[13px] font-medium text-muted ring-1 ring-line transition-colors ring-inset hover:text-fg"
        >Clear report</button>
      {/if}
    {/if}
  {/snippet}
</PageHeader>

{#if !loaded}
  <!-- Loading: storage answers within a frame. -->
{:else if !enabled}
  <section class="rounded-2xl bg-surface p-8 text-center shadow-card ring-1 ring-line ring-inset">
    <div class="mx-auto grid size-11 place-items-center rounded-xl bg-surface-2 text-muted"><Icon name="chart" size={20} /></div>
    <h2 class="mt-4 text-[16px] font-semibold">The privacy report is off</h2>
    <p class="mx-auto mt-1.5 max-w-md text-[13.5px] text-muted">
      Velum is still blocking trackers; it just isn’t counting them. When on, it notes which companies’ trackers were
      blocked and on how many sites, on this device and without the names of the sites you visit.
    </p>
    <button
      type="button"
      onclick={() => void updateSettings({ privacyReport: true })}
      class="mt-5 rounded-xl bg-brand px-5 py-2 text-[13.5px] font-medium text-on-brand transition-colors hover:bg-brand-strong"
    >Turn on</button>
  </section>
{:else if !week || week.blocked === 0}
  <section class="rounded-2xl bg-surface p-8 text-center shadow-card ring-1 ring-line ring-inset">
    <div class="mx-auto grid size-11 place-items-center rounded-xl bg-brand-soft text-brand"><Icon name="shield" size={20} /></div>
    <h2 class="mt-4 text-[16px] font-semibold">Nothing to report yet</h2>
    <p class="mx-auto mt-1.5 max-w-md text-[13.5px] text-muted">
      As you browse, the companies whose trackers Velum blocks will appear here, with the number of sites they tried to
      follow you on.
    </p>
  </section>
{:else}
  <section class="grid grid-cols-4 gap-4">
    {#each cards as c (c.label)}
      <div class="rounded-2xl bg-surface p-5 shadow-card ring-1 ring-line ring-inset">
        <div class={['grid size-9 place-items-center rounded-xl', c.tone]}><Icon name={c.icon} size={18} /></div>
        <div class="mt-4 text-[28px] leading-none font-semibold tracking-tight">
          <AnimatedNumber value={c.value} format={c.fmt} />
        </div>
        <div class="mt-1.5 text-[13px] text-muted">{c.label}</div>
      </div>
    {/each}
  </section>

  <section class="mt-4 rounded-2xl bg-surface p-6 shadow-card ring-1 ring-line ring-inset">
    <div class="flex items-baseline justify-between gap-4">
      <div>
        <h2 class="text-[15px] font-semibold">This week</h2>
        <p class="mt-0.5 text-[13px] text-muted">
          {#if change === null}
            Tracking requests blocked each day.
          {:else if change === 0}
            About the same as the week before.
          {:else}
            {Math.abs(change)}% {change > 0 ? 'more' : 'fewer'} than the week before.
          {/if}
        </p>
      </div>
      <span class="text-[12.5px] text-subtle">≈ {loadTime(week.savedMinutes)} of loading time saved</span>
    </div>
    <div class="mt-5 grid h-36 grid-cols-7 items-end gap-3" role="list" aria-label="Tracking requests blocked per day">
      {#each week.days as d (d.date)}
        <div class="flex h-full flex-col items-center justify-end gap-2" role="listitem" title="{longDate(d.date)}: {d.blocked.toLocaleString()}">
          <span class="text-[11.5px] text-subtle tabular-nums">{d.blocked ? d.blocked.toLocaleString() : ''}</span>
          <span class="flex min-h-0 w-full flex-1 items-end justify-center">
            <span
              class="w-full max-w-12 rounded-md bg-cat-trackers transition-[height] duration-500"
              style:height="{Math.max(d.blocked ? 4 : 2, (d.blocked / maxDay) * 100)}%"
              style:opacity={d.blocked ? 1 : 0.25}
            ></span>
          </span>
          <span class="text-[12px] text-muted">{weekday(d.date)}</span>
        </div>
      {/each}
    </div>
  </section>

  <section class="mt-4 rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
    <div class="px-6 pt-5 pb-3">
      <h2 class="text-[15px] font-semibold">Who tried to follow you</h2>
      <p class="mt-0.5 text-[13px] text-muted">By owner, most sites first. Domains no known company owns are listed on their own.</p>
    </div>
    <ul class="divide-y divide-line">
      {#each shown as c (c.name)}
        <li class="grid grid-cols-[minmax(0,1fr)_14rem_6rem] items-center gap-6 px-6 py-3">
          <div class="min-w-0">
            <div class="truncate text-[14px] font-medium" class:font-mono={!c.known} class:text-[13px]={!c.known}>{c.name}</div>
            {#if c.known}
              <div class="truncate text-[12.5px] text-subtle">
                {c.domains.slice(0, 3).join(', ')}{c.domains.length > 3 ? ` and ${c.domains.length - 3} more` : ''}
              </div>
            {/if}
          </div>
          <div class="flex items-center gap-3">
            <span class="h-2 flex-1 overflow-hidden rounded-full bg-surface-3">
              <span class="block h-full rounded-full bg-brand" style:width="{(c.sites / maxSites) * 100}%"></span>
            </span>
            <span class="w-16 text-right text-[13px] tabular-nums">{c.sites} {c.sites === 1 ? 'site' : 'sites'}</span>
          </div>
          <span class="text-right text-[12.5px] text-muted tabular-nums">{c.requests.toLocaleString()} blocked</span>
        </li>
      {/each}
    </ul>
    {#if companies.length > TOP}
      <div class="border-t border-line px-6 py-3">
        <button type="button" onclick={() => (showAll = !showAll)} class="text-[13px] font-medium text-brand hover:underline">
          {showAll ? 'Show fewer' : `Show all ${companies.length}`}
        </button>
      </div>
    {/if}
  </section>

  <p class="mt-5 text-[12.5px] text-subtle">
    Counting since {since}; days older than {KEEP_DAYS} are deleted. Only third-party requests blocked by ad and tracker
    lists count. Sites are kept as short local hashes, so the report knows how many there were but not which. Data and
    time saved are rough estimates. Nothing here leaves your browser.
  </p>
{/if}
