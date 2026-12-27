<script lang="ts">
  import { onMount } from 'svelte';
  import PageHeader from './PageHeader.svelte';
  import Icon, { type IconName } from '@/src/ui/components/Icon.svelte';
  import AnimatedNumber from '@/src/ui/components/AnimatedNumber.svelte';
  import { getSites, getStats, pausedHosts, DEFAULT_STATS } from '@/src/storage/settings';
  import { getEnabledLists } from '@/src/lists/state';
  import { kv, isExtension } from '@/src/platform/ext';
  import { estimateSavings } from '@/src/engine/insights-core';
  import { fmt, locale, t } from '@/src/i18n';
  import { formatMb } from '@/src/ui/format';

  let stats = $state({ ...DEFAULT_STATS });
  let paused = $state<string[]>([]);
  let listCount = $state(0);

  async function load() {
    const [s, sites, lists] = await Promise.all([getStats(), getSites(), getEnabledLists()]);
    stats = isExtension ? s : { ...s, lifetimeBlocked: 12480, lifetimeAds: 7311, lifetimeTrackers: 4902 };
    paused = pausedHosts(sites);
    listCount = lists.length;
  }

  onMount(() => {
    void load();
    return kv.watch(() => void load());
  });

  const other = $derived(Math.max(0, stats.lifetimeBlocked - stats.lifetimeAds - stats.lifetimeTrackers));
  // Rough, conservative estimates per blocked request, shared with the privacy report.
  const saved = $derived(estimateSavings(stats.lifetimeBlocked));
  const savedMb = $derived(saved.mb);
  const savedMin = $derived(saved.minutes);

  const cards = $derived<{ label: string; value: number; icon: IconName; tone: string; fmt?: (n: number) => string }[]>([
    { label: t('overview_requests_blocked'), value: stats.lifetimeBlocked, icon: 'shield', tone: 'text-brand bg-brand-soft' },
    { label: t('category_ads'), value: stats.lifetimeAds, icon: 'eyeOff', tone: 'text-cat-ads bg-brand-soft' },
    { label: t('category_trackers'), value: stats.lifetimeTrackers, icon: 'activity', tone: 'text-cat-trackers bg-surface-2' },
    {
      label: t('overview_data_saved'),
      value: savedMb,
      icon: 'chart',
      tone: 'text-ok bg-ok-soft',
      fmt: formatMb,
    },
  ]);

  const since = $derived(new Date(stats.since).toLocaleDateString(locale(), { dateStyle: 'long' }));
</script>

<PageHeader title={t('nav_overview')} subtitle={t('overview_subtitle', { date: since })} />

<section class="grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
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

<section class="mt-4 grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-3">
  <div class="col-span-2 rounded-2xl bg-surface p-6 shadow-card ring-1 ring-line ring-inset">
    <h2 class="text-[15px] font-semibold">{t('overview_what_blocked')}</h2>
    <p class="mt-0.5 text-[13px] text-muted">{t('overview_share')}</p>
    <div class="mt-5 flex h-3 gap-1 overflow-hidden rounded-full bg-surface-3">
      {#if stats.lifetimeBlocked}
        <span class="bg-cat-ads" style:width="{(stats.lifetimeAds / stats.lifetimeBlocked) * 100}%"></span>
        <span class="bg-cat-trackers" style:width="{(stats.lifetimeTrackers / stats.lifetimeBlocked) * 100}%"></span>
        <span class="bg-cat-annoyances" style:width="{(other / stats.lifetimeBlocked) * 100}%"></span>
      {/if}
    </div>
    <div class="mt-4 flex flex-wrap gap-x-6 gap-y-1.5 text-[13px]">
      <span class="flex items-center gap-2"><span class="size-2.5 rounded-sm bg-cat-ads"></span>{t('category_ads')} <b class="font-semibold tabular-nums">{fmt(stats.lifetimeAds)}</b></span>
      <span class="flex items-center gap-2"><span class="size-2.5 rounded-sm bg-cat-trackers"></span>{t('category_trackers')} <b class="font-semibold tabular-nums">{fmt(stats.lifetimeTrackers)}</b></span>
      <span class="flex items-center gap-2"><span class="size-2.5 rounded-sm bg-cat-annoyances"></span>{t('overview_others')} <b class="font-semibold tabular-nums">{fmt(other)}</b></span>
    </div>
    <p class="mt-5 border-t border-line pt-4 text-[12.5px] text-subtle">
      {t('overview_time_saved', { minutes: Math.round(savedMin) })}
      <a href="#/insights" class="ml-1 font-medium text-brand hover:underline">{t('overview_see_report')}</a>
    </p>
  </div>

  <div class="col-span-2 grid grid-cols-2 gap-3 md:gap-4 lg:col-span-1 lg:flex lg:flex-col">
    <a href="#/lists" class="group rounded-2xl bg-surface p-5 shadow-card ring-1 ring-line ring-inset transition-colors hover:ring-line-strong">
      <div class="flex items-center justify-between text-muted"><Icon name="list" /><Icon name="external" size={14} class="opacity-0 transition-opacity group-hover:opacity-100" /></div>
      <div class="mt-3 text-[22px] font-semibold">{listCount}</div>
      <div class="text-[13px] text-muted">{t('overview_lists_active')}</div>
    </a>
    <a href="#/sites" class="group rounded-2xl bg-surface p-5 shadow-card ring-1 ring-line ring-inset transition-colors hover:ring-line-strong">
      <div class="flex items-center justify-between text-muted"><Icon name="shieldOff" /><Icon name="external" size={14} class="opacity-0 transition-opacity group-hover:opacity-100" /></div>
      <div class="mt-3 text-[22px] font-semibold">{paused.length}</div>
      <div class="text-[13px] text-muted">{t('overview_sites_paused')}</div>
    </a>
  </div>
</section>
