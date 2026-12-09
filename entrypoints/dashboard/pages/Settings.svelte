<script lang="ts">
  import { onMount } from 'svelte';
  import PageHeader from './PageHeader.svelte';
  import Toggle from '@/src/ui/components/Toggle.svelte';
  import Segmented from '@/src/ui/components/Segmented.svelte';
  import {
    applyTheme,
    DEFAULT_SETTINGS,
    getSettings,
    PROFILES,
    updateSettings,
    type GlobalSettings,
    type Theme,
  } from '@/src/storage/settings';

  let s = $state<GlobalSettings>({ ...DEFAULT_SETTINGS });

  onMount(async () => {
    s = await getSettings();
  });

  async function save(patch: Partial<GlobalSettings>) {
    s = await updateSettings(patch);
    if (patch.theme) applyTheme(patch.theme);
  }

  const THEMES: { id: Theme; label: string }[] = [
    { id: 'system', label: 'System' },
    { id: 'light', label: 'Light' },
    { id: 'dark', label: 'Dark' },
  ];
</script>

<PageHeader title="Settings" subtitle="Sensible defaults. Change only what you need." />

<div class="flex flex-col gap-4">
  <section class="rounded-2xl bg-surface p-6 shadow-card ring-1 ring-line ring-inset">
    <h2 class="text-[15px] font-semibold">Default protection level</h2>
    <p class="mt-0.5 mb-4 text-[13px] text-muted">Used on every site unless you choose otherwise in the popup.</p>
    <div class="max-w-xl">
      <Segmented label="Default protection level" options={PROFILES} bind:value={s.defaultProfile} onchange={(v) => save({ defaultProfile: v })} />
    </div>
    <p class="mt-2 text-[12.5px] text-subtle">{PROFILES.find((p) => p.id === s.defaultProfile)?.hint}</p>
  </section>

  <section class="divide-y divide-line rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
    {#each [
      { key: 'cookieBanners', title: 'Reject cookie banners', text: 'Automatically decline non-essential cookies, then hide the banner.' },
      { key: 'annoyances', title: 'Hide annoyances', text: 'Newsletter pop-ups, push-notification prompts and floating widgets.' },
      { key: 'showBadgeCount', title: 'Show count on toolbar icon', text: 'Number of requests blocked on the current page.' },
    ] as const as row (row.key)}
      <div class="flex items-center gap-4 px-6 py-4">
        <div class="flex-1">
          <div class="text-[14px] font-medium">{row.title}</div>
          <div class="text-[13px] text-muted">{row.text}</div>
        </div>
        <Toggle label={row.title} checked={s[row.key]} onchange={(v) => save({ [row.key]: v })} />
      </div>
    {/each}
  </section>

  <section class="rounded-2xl bg-surface p-6 shadow-card ring-1 ring-line ring-inset">
    <h2 class="text-[15px] font-semibold">Appearance</h2>
    <p class="mt-0.5 mb-4 text-[13px] text-muted">Follows your system by default.</p>
    <div class="max-w-xs">
      <Segmented label="Theme" options={THEMES} bind:value={s.theme} onchange={(v) => save({ theme: v })} />
    </div>
  </section>
</div>
