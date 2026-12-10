<script lang="ts">
  import { onMount } from 'svelte';
  import PageHeader from './PageHeader.svelte';
  import Toggle from '@/src/ui/components/Toggle.svelte';
  import { DEFAULT_SETTINGS, getSettings, KEYS, type GlobalSettings } from '@/src/storage/settings';
  import { getListOverrides, isEnabled, setTweak } from '@/src/lists/state';
  import { TWEAK_GROUPS, TWEAKS, tweakOn, type Tweak } from '@/src/lists/tweaks';
  import { kv } from '@/src/platform/ext';

  /** Group to scroll to, from `#/tweaks?section=<groupId>` (the command palette links here). */
  let { section = null }: { section?: string | null } = $props();

  $effect(() => {
    if (section) document.getElementById(`tweaks-${section}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  let settings = $state<GlobalSettings>({ ...DEFAULT_SETTINGS });
  let lists = $state<Record<string, boolean>>({});

  onMount(() => {
    const load = async () => {
      [settings, lists] = await Promise.all([getSettings(), getListOverrides()]);
    };
    void load();
    // The popup, the command palette and Settings change these too.
    return kv.watch((changes) => {
      if (KEYS.settings in changes || KEYS.lists in changes) void load();
    });
  });

  const on = (t: Tweak) => tweakOn(t, settings.tweaks, (id) => isEnabled(id, lists));
  const groups = TWEAK_GROUPS.map((g) => ({ ...g, tweaks: TWEAKS.filter((t) => t.group === g.id) }));
</script>

<PageHeader title="Site tweaks" subtitle="Plain switches for distractions and annoyances. They apply the next time a page loads." />

<div class="flex flex-col gap-4">
  {#each groups as group (group.id)}
    <section id={`tweaks-${group.id}`} class="scroll-mt-6 divide-y divide-line rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
      <div class="px-6 pt-5 pb-3">
        <h2 class="text-[15px] font-semibold">{group.name}</h2>
        {#if group.hosts.length}
          <p class="mt-0.5 text-[13px] text-muted">On {group.hosts.join(' and ')}.</p>
        {/if}
      </div>
      {#each group.tweaks as t (t.id)}
        <div class="flex items-center gap-4 px-6 py-4">
          <div class="flex-1">
            <div class="text-[14px] font-medium">{t.title}</div>
            <div class="text-[13px] text-muted">{t.description}</div>
          </div>
          <Toggle label={t.title} checked={on(t)} onchange={(v) => setTweak(t, v)} />
        </div>
      {/each}
    </section>
  {/each}

  <p class="px-1 text-[12.5px] text-subtle">
    Tweaks change pages, so they follow the same rules as element hiding: not on Relaxed or paused sites, and not where
    you turned element hiding or scriptlets off under Sites. “Fix this site” covers them along with the rest of element
    hiding and scriptlets, and the request log names the tweak behind each hidden element.
  </p>
</div>
