<script lang="ts">
  import { onMount, tick } from 'svelte';
  import PageHeader from './PageHeader.svelte';
  import Icon from '@/src/ui/components/Icon.svelte';
  import { getSites, hasExceptions, hasUserHiding, PROFILES, updateSite, type SiteSettings } from '@/src/storage/settings';
  import { kv } from '@/src/platform/ext';

  /** A site to bring into view, from the command palette (`#/sites?host=…`). */
  let { focusHost = null }: { focusHost?: string | null } = $props();

  let sites = $state<[string, SiteSettings][]>([]);

  async function load() {
    sites = Object.entries(await getSites()).sort(([a], [b]) => a.localeCompare(b));
  }

  const rowId = (host: string) => `site-${host}`;

  onMount(() => {
    void load().then(async () => {
      if (!focusHost) return;
      await tick();
      document.getElementById(rowId(focusHost))?.scrollIntoView({ block: 'center' });
    });
    return kv.watch(() => void load());
  });

  const profileLabel = (s: SiteSettings) => PROFILES.find((p) => p.id === s.profile)?.label ?? 'Default';

  async function reset(host: string) {
    await updateSite(host, {
      enabled: true,
      profile: undefined,
      allow: undefined,
      cosmetics: undefined,
      scriptlets: undefined,
      autoReject: undefined,
      hide: undefined,
    });
  }

  /** Parts of Velum switched off per site (with “Fix this site” or below). */
  const SWITCHES = [
    { key: 'cosmetics', label: 'Element hiding off', name: 'element hiding' },
    { key: 'scriptlets', label: 'Scriptlets off', name: 'scriptlets' },
    { key: 'autoReject', label: 'Cookie auto-reject off', name: 'cookie auto-reject' },
  ] as const;

  async function removeAllowed(host: string, s: SiteSettings, allowed: string) {
    await updateSite(host, { allow: (s.allow ?? []).filter((h) => h !== allowed) });
  }

  async function unhide(host: string, s: SiteSettings, selector: string) {
    await updateSite(host, { hide: (s.hide ?? []).filter((sel) => sel !== selector) });
  }
</script>

<PageHeader title="Sites" subtitle="Sites where you paused Velum, picked a protection level, made an exception or hid elements." />

{#if sites.length}
  <div class="overflow-hidden rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
    <div class="grid grid-cols-[1fr_140px_140px_48px] border-b border-line bg-surface-2 px-5 py-2.5 text-[12px] font-medium text-muted">
      <span>Site</span><span>Protection</span><span>Level</span><span></span>
    </div>
    {#each sites as [host, s] (host)}
      <div
        id={rowId(host)}
        aria-current={host === focusHost ? 'true' : undefined}
        class={['border-b border-line px-5 py-3 last:border-b-0', host === focusHost && 'bg-brand-soft/60']}
      >
      <div class="grid grid-cols-[1fr_140px_140px_48px] items-center text-[13.5px]">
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
      {#if hasExceptions(s)}
        <div class="mt-2 flex flex-wrap items-center gap-1.5 pl-[26px] text-[12px]" aria-label={`Exceptions on ${host}`}>
          <span class="mr-1 text-muted">Exceptions:</span>
          {#each s.allow ?? [] as allowed (allowed)}
            <span class="inline-flex items-center gap-1 rounded-lg bg-surface-2 py-0.5 pr-0.5 pl-2 ring-1 ring-line ring-inset">
              <span class="text-muted">Allows</span> <span class="font-medium">{allowed}</span>
              <button
                type="button"
                onclick={() => removeAllowed(host, s, allowed)}
                class="grid size-5 place-items-center rounded-md text-subtle hover:bg-surface-3 hover:text-fg"
                aria-label={`Block ${allowed} on ${host} again`}
                title="Remove exception"
              ><Icon name="x" size={12} /></button>
            </span>
          {/each}
          {#each SWITCHES as k (k.key)}
            {#if s[k.key] === false}
              <span class="inline-flex items-center gap-1 rounded-lg bg-surface-2 py-0.5 pr-0.5 pl-2 ring-1 ring-line ring-inset">
                <span class="font-medium">{k.label}</span>
                <button
                  type="button"
                  onclick={() => updateSite(host, { [k.key]: undefined })}
                  class="grid size-5 place-items-center rounded-md text-subtle hover:bg-surface-3 hover:text-fg"
                  aria-label={`Turn ${k.name} back on for ${host}`}
                  title="Remove exception"
                ><Icon name="x" size={12} /></button>
              </span>
            {/if}
          {/each}
        </div>
      {/if}
      {#if hasUserHiding(s)}
        <div class="mt-2 flex flex-wrap items-center gap-1.5 pl-[26px] text-[12px]" aria-label={`Hidden elements on ${host}`}>
          <span class="mr-1 text-muted">Hidden:</span>
          {#each s.hide ?? [] as selector (selector)}
            <span class="inline-flex max-w-full items-center gap-1 rounded-lg bg-surface-2 py-0.5 pr-0.5 pl-2 ring-1 ring-line ring-inset">
              <code class="truncate font-mono text-[11.5px]" title={selector}>{selector}</code>
              <button
                type="button"
                onclick={() => unhide(host, s, selector)}
                class="grid size-5 shrink-0 place-items-center rounded-md text-subtle hover:bg-surface-3 hover:text-fg"
                aria-label={`Show ${selector} on ${host} again`}
                title="Show again"
              ><Icon name="x" size={12} /></button>
            </span>
          {/each}
        </div>
      {/if}
      </div>
    {/each}
  </div>
{:else}
  <div class="rounded-2xl bg-surface px-6 py-16 text-center shadow-card ring-1 ring-line ring-inset">
    <div class="mx-auto grid size-12 place-items-center rounded-2xl bg-surface-2 text-muted"><Icon name="globe" size={22} /></div>
    <h2 class="mt-4 text-[15px] font-semibold">Every site uses your defaults</h2>
    <p class="mx-auto mt-1 max-w-sm text-[13.5px] text-muted">
      Pause Velum, choose a different protection level, use “Fix this site” or hide an element from the toolbar
      popup, and the site will show up here.
    </p>
  </div>
{/if}
