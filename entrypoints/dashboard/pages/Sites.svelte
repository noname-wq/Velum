<script lang="ts">
  import { onMount, tick } from 'svelte';
  import PageHeader from './PageHeader.svelte';
  import Icon from '@/src/ui/components/Icon.svelte';
  import { getSites, hasExceptions, hasUserHiding, PROFILES, updateSite, type SiteSettings } from '@/src/storage/settings';
  import { kv } from '@/src/platform/ext';
  import ManagedNote from '@/src/ui/components/ManagedNote.svelte';
  import { getPolicy } from '@/src/storage/managed';
  import { EMPTY_POLICY, siteLocked } from '@/src/storage/managed-core';
  import { t } from '@/src/i18n';

  /** A site to bring into view, from the command palette (`#/sites?host=…`). */
  let { focusHost = null }: { focusHost?: string | null } = $props();

  let sites = $state<[string, SiteSettings][]>([]);
  /** The organisation's policy: sites it sets are marked, and what it sets cannot be removed here. */
  let policy = $state(EMPTY_POLICY);

  async function load() {
    const [all, p] = await Promise.all([getSites(), getPolicy()]);
    sites = Object.entries(all).sort(([a], [b]) => a.localeCompare(b));
    policy = p;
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

  const profileLabel = (s: SiteSettings) => PROFILES.find((p) => p.id === s.profile)?.label ?? t('sites_default');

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
    { key: 'cosmetics', label: 'sites_off_cosmetics', turnOn: 'sites_on_cosmetics' },
    { key: 'scriptlets', label: 'sites_off_scriptlets', turnOn: 'sites_on_scriptlets' },
    { key: 'autoReject', label: 'sites_off_autoReject', turnOn: 'sites_on_autoReject' },
  ] as const;

  async function removeAllowed(host: string, s: SiteSettings, allowed: string) {
    await updateSite(host, { allow: (s.allow ?? []).filter((h) => h !== allowed) });
  }

  async function unhide(host: string, s: SiteSettings, selector: string) {
    await updateSite(host, { hide: (s.hide ?? []).filter((sel) => sel !== selector) });
  }
</script>

<PageHeader title={t('nav_sites')} subtitle={t('sites_subtitle')} />

{#if sites.length}
  <div class="overflow-hidden rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
    <div class="hidden grid-cols-[1fr_140px_140px_48px] border-b border-line bg-surface-2 px-5 py-2.5 text-[12px] font-medium text-muted sm:grid">
      <span>{t('sites_col_site')}</span><span>{t('sites_col_protection')}</span><span>{t('sites_col_level')}</span><span></span>
    </div>
    {#each sites as [host, s] (host)}
      <div
        id={rowId(host)}
        aria-current={host === focusHost ? 'true' : undefined}
        class={['border-b border-line px-5 py-3 last:border-b-0', host === focusHost && 'bg-brand-soft/60']}
      >
      <div class="grid grid-cols-[minmax(0,1fr)_auto_40px] items-center gap-x-3 text-[13.5px] sm:grid-cols-[1fr_140px_140px_48px] sm:gap-x-0">
        <span class="flex min-w-0 items-center gap-2.5 font-medium">
          <Icon name="globe" size={16} class="shrink-0 text-subtle" />
          <span class="min-w-0">
            <span class="block truncate">{host}</span>
            <span class="block text-[12px] font-normal text-muted sm:hidden">{profileLabel(s)}</span>
            {#if policy.sites[host]}<ManagedNote class="mt-0.5 font-normal" />{/if}
          </span>
        </span>
        <span>
          {#if s.enabled}
            <span class="inline-flex items-center gap-1.5 text-ok"><span class="size-1.5 rounded-full bg-ok"></span>{t('sites_on')}</span>
          {:else}
            <span class="inline-flex items-center gap-1.5 text-off"><span class="size-1.5 rounded-full bg-off"></span>{t('site_paused')}</span>
          {/if}
        </span>
        <span class="hidden text-muted sm:block">{profileLabel(s)}</span>
        <button
          type="button"
          onclick={() => reset(host)}
          class="grid size-8 place-items-center rounded-lg text-subtle transition-colors hover:bg-surface-2 hover:text-fg"
          title={t('sites_reset')}
          aria-label={t('sites_reset_host', { host })}
        >
          <Icon name="x" size={16} />
        </button>
      </div>
      {#if hasExceptions(s)}
        <div class="mt-2 flex flex-wrap items-center gap-1.5 pl-[26px] text-[12px]" aria-label={t('sites_exceptions_on', { host })}>
          <span class="mr-1 text-muted">{t('sites_exceptions')}</span>
          {#each s.allow ?? [] as allowed (allowed)}
            <span class="inline-flex items-center gap-1 rounded-lg bg-surface-2 py-0.5 pr-0.5 pl-2 ring-1 ring-line ring-inset">
              <span class="text-muted">{t('sites_allows')}</span> <span class="font-medium">{allowed}</span>
              <button
                type="button"
                onclick={() => removeAllowed(host, s, allowed)}
                class="grid size-5 place-items-center rounded-md text-subtle hover:bg-surface-3 hover:text-fg"
                aria-label={t('sites_block_again', { allowed, host })}
                title={t('sites_remove_exception')}
              ><Icon name="x" size={12} /></button>
            </span>
          {/each}
          {#each SWITCHES as k (k.key)}
            {#if s[k.key] === false && siteLocked(policy, host, k.key)}
              <span class="inline-flex items-center gap-1 rounded-lg bg-surface-2 px-2 py-0.5 ring-1 ring-line ring-inset" title={t('managed_note')}>
                <span class="font-medium">{t(k.label)}</span>
                <Icon name="building" size={12} class="text-subtle" />
              </span>
            {:else if s[k.key] === false}
              <span class="inline-flex items-center gap-1 rounded-lg bg-surface-2 py-0.5 pr-0.5 pl-2 ring-1 ring-line ring-inset">
                <span class="font-medium">{t(k.label)}</span>
                <button
                  type="button"
                  onclick={() => updateSite(host, { [k.key]: undefined })}
                  class="grid size-5 place-items-center rounded-md text-subtle hover:bg-surface-3 hover:text-fg"
                  aria-label={t(k.turnOn, { host })}
                  title={t('sites_remove_exception')}
                ><Icon name="x" size={12} /></button>
              </span>
            {/if}
          {/each}
        </div>
      {/if}
      {#if hasUserHiding(s)}
        <div class="mt-2 flex flex-wrap items-center gap-1.5 pl-[26px] text-[12px]" aria-label={t('sites_hidden_on', { host })}>
          <span class="mr-1 text-muted">{t('sites_hidden')}</span>
          {#each s.hide ?? [] as selector (selector)}
            <span class="inline-flex max-w-full items-center gap-1 rounded-lg bg-surface-2 py-0.5 pr-0.5 pl-2 ring-1 ring-line ring-inset">
              <code class="truncate font-mono text-[11.5px]" title={selector}>{selector}</code>
              <button
                type="button"
                onclick={() => unhide(host, s, selector)}
                class="grid size-5 shrink-0 place-items-center rounded-md text-subtle hover:bg-surface-3 hover:text-fg"
                aria-label={t('sites_show_again_on', { selector, host })}
                title={t('sites_show_again')}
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
    <h2 class="mt-4 text-[15px] font-semibold">{t('sites_empty_title')}</h2>
    <p class="mx-auto mt-1 max-w-sm text-[13.5px] text-muted">
      {t('sites_empty_body')}
    </p>
  </div>
{/if}
