<script lang="ts">
  import { onMount } from 'svelte';
  import PageHeader from './PageHeader.svelte';
  import Icon from '@/src/ui/components/Icon.svelte';
  import { getSites, PROFILES, updateSite, type SiteSettings } from '@/src/storage/settings';
  import { kv } from '@/src/platform/ext';

  let sites = $state<[string, SiteSettings][]>([]);

  async function load() {
    sites = Object.entries(await getSites()).sort(([a], [b]) => a.localeCompare(b));
  }

  onMount(() => {
    void load();
    return kv.watch(() => void load());
  });

  const profileLabel = (s: SiteSettings) => PROFILES.find((p) => p.id === s.profile)?.label ?? 'Default';

  async function reset(host: string) {
    await updateSite(host, { enabled: true, profile: undefined });
  }
</script>

<PageHeader title="Sites" subtitle="Sites where you paused Velum or picked a custom protection level." />

{#if sites.length}
  <div class="overflow-hidden rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
    <div class="grid grid-cols-[1fr_140px_140px_48px] border-b border-line bg-surface-2 px-5 py-2.5 text-[12px] font-medium text-muted">
      <span>Site</span><span>Protection</span><span>Level</span><span></span>
    </div>
    {#each sites as [host, s] (host)}
      <div class="grid grid-cols-[1fr_140px_140px_48px] items-center border-b border-line px-5 py-3 text-[13.5px] last:border-b-0">
        <span class="flex items-center gap-2.5 font-medium"><Icon name="globe" size={16} class="text-subtle" />{host}</span>
        <span>
          {#if s.enabled}
            <span class="inline-flex items-center gap-1.5 text-ok"><span class="size-1.5 rounded-full bg-ok"></span>On</span>
          {:else}
            <span class="inline-flex items-center gap-1.5 text-off"><span class="size-1.5 rounded-full bg-off"></span>Paused</span>
          {/if}
        </span>
        <span class="text-muted">{profileLabel(s)}</span>
        <button
          type="button"
          onclick={() => reset(host)}
          class="grid size-8 place-items-center rounded-lg text-subtle transition-colors hover:bg-surface-2 hover:text-fg"
          title="Reset to defaults"
          aria-label={`Reset ${host}`}
        >
          <Icon name="x" size={16} />
        </button>
      </div>
    {/each}
  </div>
{:else}
  <div class="rounded-2xl bg-surface px-6 py-16 text-center shadow-card ring-1 ring-line ring-inset">
    <div class="mx-auto grid size-12 place-items-center rounded-2xl bg-surface-2 text-muted"><Icon name="globe" size={22} /></div>
    <h2 class="mt-4 text-[15px] font-semibold">Every site uses your defaults</h2>
    <p class="mx-auto mt-1 max-w-sm text-[13.5px] text-muted">
      Pause Velum or choose a different protection level from the toolbar popup and the site will show up here.
    </p>
  </div>
{/if}
