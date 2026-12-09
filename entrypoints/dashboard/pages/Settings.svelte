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
  import { getListOverrides, isEnabled, setListEnabled } from '@/src/lists/state';

  let s = $state<GlobalSettings>({ ...DEFAULT_SETTINGS });
  let lists = $state<Record<string, boolean>>({});

  onMount(async () => {
    s = await getSettings();
    lists = await getListOverrides();
  });

  // Content toggles map onto filter lists; the badge toggle is a plain setting.
  const ROWS = [
    { list: 'adguard-cookies', title: 'Hide cookie banners', text: 'Hides cookie consent pop-ups that are left on the page.' },
    { list: 'adguard-popups', title: 'Hide pop-ups and newsletters', text: 'Subscription prompts, push-notification nags and overlays.' },
    { list: 'adguard-widgets', title: 'Hide chat and social widgets', text: 'Support chats, share bars and other floating widgets.' },
  ] as const;

  async function toggleList(id: string, value: boolean) {
    await setListEnabled(id, value);
    lists = await getListOverrides();
  }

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
    <div class="flex items-center gap-4 px-6 py-4">
      <div class="flex-1">
        <div class="text-[14px] font-medium">Reject cookies automatically</div>
        <div class="text-[13px] text-muted">
          Answers cookie banners with “reject all” for you, using rules for common consent platforms. Not on Relaxed
          or paused sites; turn it off for one site under Sites or with “Fix this site”.
        </div>
      </div>
      <Toggle label="Reject cookies automatically" checked={s.autoReject} onchange={(v) => save({ autoReject: v })} />
    </div>
    {#each ROWS as row (row.list)}
      <div class="flex items-center gap-4 px-6 py-4">
        <div class="flex-1">
          <div class="text-[14px] font-medium">{row.title}</div>
          <div class="text-[13px] text-muted">{row.text}</div>
        </div>
        <Toggle label={row.title} checked={isEnabled(row.list, lists)} onchange={(v) => toggleList(row.list, v)} />
      </div>
    {/each}
    <div class="flex items-center gap-4 px-6 py-4">
      <div class="flex-1">
        <div class="text-[14px] font-medium">Show count on toolbar icon</div>
        <div class="text-[13px] text-muted">Number of requests blocked on the current page.</div>
      </div>
      <Toggle label="Show count on toolbar icon" checked={s.showBadgeCount} onchange={(v) => save({ showBadgeCount: v })} />
    </div>
  </section>

  <section class="rounded-2xl bg-surface p-6 shadow-card ring-1 ring-line ring-inset">
    <h2 class="text-[15px] font-semibold">Appearance</h2>
    <p class="mt-0.5 mb-4 text-[13px] text-muted">Follows your system by default.</p>
    <div class="max-w-xs">
      <Segmented label="Theme" options={THEMES} bind:value={s.theme} onchange={(v) => save({ theme: v })} />
    </div>
  </section>
</div>
