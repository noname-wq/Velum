<script lang="ts">
  import { onMount } from 'svelte';
  import PageHeader from './PageHeader.svelte';
  import Toggle from '@/src/ui/components/Toggle.svelte';
  import ManagedNote from '@/src/ui/components/ManagedNote.svelte';
  import { getPolicy } from '@/src/storage/managed';
  import { EMPTY_POLICY, listLocked } from '@/src/storage/managed-core';
  import { DEFAULT_SETTINGS, getSettings, KEYS, type GlobalSettings } from '@/src/storage/settings';
  import { getListOverrides, isEnabled, setTweak } from '@/src/lists/state';
  import { TWEAK_GROUPS, TWEAKS, tweakOn, type Tweak } from '@/src/lists/tweaks';
  import { kv } from '@/src/platform/ext';
  import { locale, t } from '@/src/i18n';
  import { tweakDescription, tweakGroupName, tweakTitle } from '@/src/lists/texts';

  /** Group to scroll to, from `#/tweaks?section=<groupId>` (the command palette links here). */
  let { section = null }: { section?: string | null } = $props();

  $effect(() => {
    if (section) document.getElementById(`tweaks-${section}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  let settings = $state<GlobalSettings>({ ...DEFAULT_SETTINGS });
  let lists = $state<Record<string, boolean>>({});
  /** List tweaks follow their list, which the organisation's policy may lock. */
  let policy = $state(EMPTY_POLICY);
  const locked = (tw: Tweak) => !!tw.list && listLocked(policy, tw.list);

  onMount(() => {
    const load = async () => {
      [settings, lists, policy] = await Promise.all([getSettings(), getListOverrides(), getPolicy()]);
    };
    void load();
    // The popup, the command palette and Settings change these too.
    return kv.watch((changes) => {
      if (KEYS.settings in changes || KEYS.lists in changes) void load();
    });
  });

  const on = (tw: Tweak) => tweakOn(tw, settings.tweaks, (id) => isEnabled(id, lists));
  const groups = TWEAK_GROUPS.map((g) => ({ ...g, tweaks: TWEAKS.filter((tw) => tw.group === g.id) }));
</script>

<PageHeader title={t('nav_tweaks')} subtitle={t('tweaks_subtitle')} />

<div class="flex flex-col gap-4">
  {#each groups as group (group.id)}
    <section id={`tweaks-${group.id}`} class="scroll-mt-6 divide-y divide-line rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
      <div class="px-6 pt-5 pb-3">
        <h2 class="text-[15px] font-semibold">{tweakGroupName(group)}</h2>
        {#if group.hosts.length}
          <p class="mt-0.5 text-[13px] text-muted">{t('tweaks_on_hosts', { hosts: new Intl.ListFormat(locale(), { type: 'conjunction' }).format(group.hosts) })}</p>
        {/if}
      </div>
      {#each group.tweaks as tw (tw.id)}
        <div class="flex items-center gap-4 px-6 py-4">
          <div class="flex-1">
            <div class="text-[14px] font-medium">{tweakTitle(tw)}</div>
            <div class="text-[13px] text-muted">{tweakDescription(tw)}</div>
            {#if locked(tw)}<ManagedNote class="mt-1" />{/if}
          </div>
          <Toggle label={tweakTitle(tw)} checked={on(tw)} disabled={locked(tw)} onchange={(v) => setTweak(tw, v)} />
        </div>
      {/each}
    </section>
  {/each}

  <p class="px-1 text-[12.5px] text-subtle">
    {t('tweaks_footer')}
  </p>
</div>
