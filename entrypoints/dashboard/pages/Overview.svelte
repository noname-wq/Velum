<script lang="ts">
  import { onMount } from 'svelte';
  import PageHeader from './PageHeader.svelte';
  import Icon, { type IconName } from '@/src/ui/components/Icon.svelte';
  import AnimatedNumber from '@/src/ui/components/AnimatedNumber.svelte';
  import { getSites, getStats, pausedHosts, DEFAULT_STATS } from '@/src/storage/settings';
  import { getEnabledLists } from '@/src/lists/state';
  import { kv, isExtension } from '@/src/platform/ext';

  let { welcome = false }: { welcome?: boolean } = $props();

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
  // Rough, conservative estimates: ~25 KB and ~40 ms per blocked request.
  const savedMb = $derived((stats.lifetimeBlocked * 25) / 1024);
  const savedMin = $derived((stats.lifetimeBlocked * 0.04) / 60);

  const cards = $derived<{ label: string; value: number; icon: IconName; tone: string; fmt?: (n: number) => string }[]>([
    { label: 'Requests blocked', value: stats.lifetimeBlocked, icon: 'shield', tone: 'text-brand bg-brand-soft' },
    { label: 'Ads', value: stats.lifetimeAds, icon: 'eyeOff', tone: 'text-cat-ads bg-brand-soft' },
    { label: 'Trackers', value: stats.lifetimeTrackers, icon: 'activity', tone: 'text-cat-trackers bg-surface-2' },
    {
      label: 'Data saved',
      value: savedMb,
      icon: 'chart',
      tone: 'text-ok bg-ok-soft',
      fmt: (n) => (n >= 1024 ? `${(n / 1024).toFixed(1)} GB` : `${n.toFixed(n < 10 ? 1 : 0)} MB`),
    },
  ]);

  const since = $derived(new Date(stats.since).toLocaleDateString(undefined, { dateStyle: 'long' }));
</script>

{#if welcome}
  <section class="relative mb-8 overflow-hidden rounded-2xl bg-brand p-7 text-on-brand shadow-card">
    <div class="absolute -top-16 -right-10 size-64 rounded-full bg-white/10 blur-2xl" aria-hidden="true"></div>
    <div class="relative max-w-xl">
      <div class="flex items-center gap-2 text-[13px] font-medium opacity-90"><Icon name="sparkle" size={15} /> Welcome to Velum</div>
      <h2 class="mt-2 text-[24px] leading-tight font-semibold tracking-tight">You’re protected. Nothing else to set up.</h2>
      <p class="mt-2 text-[14px] leading-relaxed opacity-90">
        Velum blocks ads, trackers and cookie banners out of the box. Click the toolbar icon on any site to see what
        was blocked, pause protection, or choose a stricter level.
      </p>
      <a href="#/lists" class="mt-5 inline-flex items-center gap-2 rounded-xl bg-white/15 px-4 py-2 text-[13px] font-medium ring-1 ring-white/25 transition-colors hover:bg-white/25">
        Review filter lists <Icon name="external" size={14} />
      </a>
    </div>
  </section>
{/if}

<PageHeader title="Overview" subtitle="Everything Velum has done for you since {since}." />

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

<section class="mt-4 grid grid-cols-3 gap-4">
  <div class="col-span-2 rounded-2xl bg-surface p-6 shadow-card ring-1 ring-line ring-inset">
    <h2 class="text-[15px] font-semibold">What gets blocked</h2>
    <p class="mt-0.5 text-[13px] text-muted">Share of blocked requests by category.</p>
    <div class="mt-5 flex h-3 gap-1 overflow-hidden rounded-full bg-surface-3">
      {#if stats.lifetimeBlocked}
        <span class="bg-cat-ads" style:width="{(stats.lifetimeAds / stats.lifetimeBlocked) * 100}%"></span>
        <span class="bg-cat-trackers" style:width="{(stats.lifetimeTrackers / stats.lifetimeBlocked) * 100}%"></span>
        <span class="bg-cat-annoyances" style:width="{(other / stats.lifetimeBlocked) * 100}%"></span>
      {/if}
    </div>
    <div class="mt-4 flex gap-6 text-[13px]">
      <span class="flex items-center gap-2"><span class="size-2.5 rounded-sm bg-cat-ads"></span>Ads <b class="font-semibold tabular-nums">{stats.lifetimeAds.toLocaleString()}</b></span>
      <span class="flex items-center gap-2"><span class="size-2.5 rounded-sm bg-cat-trackers"></span>Trackers <b class="font-semibold tabular-nums">{stats.lifetimeTrackers.toLocaleString()}</b></span>
      <span class="flex items-center gap-2"><span class="size-2.5 rounded-sm bg-cat-annoyances"></span>Other <b class="font-semibold tabular-nums">{other.toLocaleString()}</b></span>
    </div>
    <p class="mt-5 border-t border-line pt-4 text-[12.5px] text-subtle">
      ≈ {savedMin.toFixed(0)} min of loading time saved. Estimates are computed locally and never leave your browser.
    </p>
  </div>

  <div class="flex flex-col gap-4">
    <a href="#/lists" class="group rounded-2xl bg-surface p-5 shadow-card ring-1 ring-line ring-inset transition-colors hover:ring-line-strong">
      <div class="flex items-center justify-between text-muted"><Icon name="list" /><Icon name="external" size={14} class="opacity-0 transition-opacity group-hover:opacity-100" /></div>
      <div class="mt-3 text-[22px] font-semibold">{listCount}</div>
      <div class="text-[13px] text-muted">filter lists active</div>
    </a>
    <a href="#/sites" class="group rounded-2xl bg-surface p-5 shadow-card ring-1 ring-line ring-inset transition-colors hover:ring-line-strong">
      <div class="flex items-center justify-between text-muted"><Icon name="shieldOff" /><Icon name="external" size={14} class="opacity-0 transition-opacity group-hover:opacity-100" /></div>
      <div class="mt-3 text-[22px] font-semibold">{paused.length}</div>
      <div class="text-[13px] text-muted">sites with protection paused</div>
    </a>
  </div>
</section>
