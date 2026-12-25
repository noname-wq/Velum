<script lang="ts">
  import Icon from '@/src/ui/components/Icon.svelte';
  import { errorMessage, t, tp } from '@/src/i18n';
  import { CATALOG } from '@/src/lists/catalog';
  import { listName } from '@/src/lists/texts';
  import { MAX_SUBSCRIPTIONS } from '@/src/engine/subscription-url';
  import { importUblock, planUblock, readUblock } from '@/src/storage/backup-client';
  import type { UblockBackup, UblockPlan } from '@/src/storage/ublock-import-core';

  /** Button styles of the section this row belongs to. */
  let { primary, secondary }: { primary: string; secondary: string } = $props();

  let input = $state<HTMLInputElement | null>(null);
  // Raw: the plan goes to storage as it is, and Svelte proxies do not serialise.
  let picked = $state.raw<{ name: string; backup: UblockBackup; plan: UblockPlan } | null>(null);
  let busy = $state(false);
  let done = $state(false);
  let error = $state<string | null>(null);

  const nameOf = (id: string) => CATALOG.filter((l) => l.id === id).map(listName)[0] ?? id;

  const added = $derived.by(() => {
    if (!picked) return [];
    const { plan } = picked;
    return [
      plan.filters && tp('ublock_filters', plan.filters),
      plan.filtersOff && tp('ublock_filters_off', plan.filtersOff),
      plan.lists.length && t('ublock_lists', { names: plan.lists.map(nameOf).join(', ') }),
      plan.subscriptions.length && `${tp('ublock_subscriptions', plan.subscriptions.length)}: ${plan.subscriptions.map((s) => s.title).join(', ')}`,
      plan.sites.length && tp('ublock_sites', plan.sites.length),
    ].filter((x) => typeof x === 'string');
  });

  const skipped = $derived.by(() => {
    if (!picked) return [];
    const { backup, plan } = picked;
    return [
      backup.unknownLists.length && t('ublock_skip_lists', { names: backup.unknownLists.join(', ') }),
      backup.trustedPatterns.length && tp('ublock_skip_patterns', backup.trustedPatterns.length),
      backup.rules && tp('ublock_skip_rules', backup.rules),
      backup.badAddresses && tp('ublock_skip_addresses', backup.badAddresses),
      plan.subscriptionsOver && tp('ublock_skip_over', plan.subscriptionsOver, { max: MAX_SUBSCRIPTIONS }),
    ].filter((x) => typeof x === 'string');
  });

  function reset() {
    picked = error = null;
    if (input) input.value = '';
  }

  async function pick() {
    const f = input?.files?.[0];
    reset();
    done = false;
    if (!f) return;
    try {
      const backup = await readUblock(f);
      picked = { name: f.name, backup, plan: await planUblock(backup) };
    } catch (err) {
      error = errorMessage(err);
    }
  }

  async function add() {
    if (!picked) return;
    busy = true;
    error = null;
    try {
      await importUblock(picked.backup);
      reset();
      done = true;
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = false;
    }
  }
</script>

<div class="flex flex-col gap-3 border-t border-line px-6 py-4">
  <div>
    <div class="text-[14px] font-medium">{t('ublock_title')}</div>
    <div class="text-[13px] text-muted">{t('ublock_text')}</div>
  </div>
  <div class="flex items-center gap-3">
    <input bind:this={input} type="file" accept=".txt,.json,text/plain,application/json" class="hidden" onchange={pick} aria-label={t('ublock_file')} />
    <button type="button" class={[secondary, 'shrink-0']} onclick={() => input?.click()} disabled={busy}>{t('backup_choose')}</button>
    {#if picked}<span class="truncate text-[12.5px] text-subtle">{picked.name}</span>{/if}
    {#if done}<span class="flex items-center gap-1 text-[12.5px] text-ok" role="status"><Icon name="check" size={14} /> {t('ublock_done')}</span>{/if}
  </div>

  {#if picked}
    <div class="rounded-xl bg-surface-2 px-4 py-3 text-[13px] ring-1 ring-line ring-inset" role="region" aria-label={t('ublock_contents')}>
      {#if added.length}
        <div class="font-medium">{t('ublock_adds')}</div>
        <ul class="mt-1 list-disc pl-5 text-muted">
          {#each added as line (line)}<li class="break-words">{line}</li>{/each}
        </ul>
      {:else}
        <div class="font-medium">{t('ublock_nothing')}</div>
      {/if}
      {#if skipped.length}
        <div class="mt-3 font-medium">{t('ublock_skipped')}</div>
        <ul class="mt-1 list-disc pl-5 text-muted">
          {#each skipped as line (line)}<li class="break-words">{line}</li>{/each}
        </ul>
      {/if}
      <div class="mt-3 flex gap-2">
        {#if added.length}<button type="button" class={primary} onclick={add} disabled={busy}>{busy ? t('ublock_adding') : t('ublock_add')}</button>{/if}
        <button type="button" class={secondary} onclick={reset} disabled={busy}>{t(added.length ? 'cancel' : 'close')}</button>
      </div>
    </div>
  {/if}
  {#if error}<p class="text-[12.5px] text-off" role="alert">{error}</p>{/if}
</div>
