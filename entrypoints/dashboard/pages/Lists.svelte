<script lang="ts">
  import { onMount } from 'svelte';
  import PageHeader from './PageHeader.svelte';
  import Icon from '@/src/ui/components/Icon.svelte';
  import Toggle from '@/src/ui/components/Toggle.svelte';
  import { CATALOG, CATEGORY_LABELS, type FilterList } from '@/src/lists/catalog';
  import { getListOverrides, isEnabled, setListEnabled } from '@/src/lists/state';

  let overrides = $state<Record<string, boolean>>({});
  let query = $state('');

  onMount(async () => {
    overrides = await getListOverrides();
  });

  const groups = $derived.by(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<FilterList['category'], FilterList[]>();
    for (const l of CATALOG) {
      if (q && !`${l.name} ${l.description}`.toLowerCase().includes(q)) continue;
      map.set(l.category, [...(map.get(l.category) ?? []), l]);
    }
    return [...map.entries()];
  });

  async function toggle(id: string, value: boolean) {
    await setListEnabled(id, value);
    overrides = await getListOverrides();
  }
</script>

<PageHeader title="Filter lists" subtitle="Curated, community-maintained lists. Velum compiles them for speed.">
  {#snippet actions()}
    <label class="flex w-64 items-center gap-2 rounded-xl bg-surface px-3 py-2 ring-1 ring-line ring-inset focus-within:shadow-ring">
      <Icon name="search" size={16} class="text-subtle" />
      <input bind:value={query} placeholder="Search lists" class="w-full bg-transparent text-[13.5px] outline-none placeholder:text-subtle" />
    </label>
  {/snippet}
</PageHeader>

<div class="mb-6 flex items-start gap-3 rounded-xl bg-warn-soft px-4 py-3 text-[13px] ring-1 ring-warn/30 ring-inset">
  <Icon name="info" size={17} class="mt-0.5 shrink-0 text-warn" />
  <p>
    Early preview: only <b>Velum Starter</b> is active in this build. The other lists are compiled into fast
    native rulesets in the next milestone — your choices here are saved and will apply automatically.
  </p>
</div>

{#each groups as [category, lists] (category)}
  <section class="mb-7">
    <h2 class="mb-3 text-[12px] font-semibold tracking-wide text-muted uppercase">{CATEGORY_LABELS[category]}</h2>
    <div class="divide-y divide-line overflow-hidden rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
      {#each lists as l (l.id)}
        <div class="flex items-center gap-4 px-5 py-4">
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2">
              <span class="text-[14px] font-medium">{l.name}</span>
              {#if l.bundled}
                <span class="rounded-md bg-ok-soft px-1.5 py-px text-[10.5px] font-medium text-ok">Active</span>
              {/if}
            </div>
            <p class="mt-0.5 text-[13px] text-muted">{l.description}</p>
          </div>
          {#if l.homepage}
            <a href={l.homepage} target="_blank" rel="noreferrer" class="text-subtle transition-colors hover:text-fg" title="Homepage">
              <Icon name="external" size={16} />
            </a>
          {/if}
          <Toggle label={`Enable ${l.name}`} checked={isEnabled(l.id, overrides)} onchange={(v) => toggle(l.id, v)} />
        </div>
      {/each}
    </div>
  </section>
{:else}
  <p class="py-16 text-center text-[14px] text-muted">No lists match “{query}”.</p>
{/each}
