<script lang="ts">
  import { onMount } from 'svelte';
  import Toggle from '@/src/ui/components/Toggle.svelte';
  import Icon from '@/src/ui/components/Icon.svelte';
  import UblockImport from './UblockImport.svelte';
  import ManagedNote from '@/src/ui/components/ManagedNote.svelte';
  import { getPolicy } from '@/src/storage/managed';
  import { ago } from '@/src/ui/format';
  import { errorMessage, showText, t, tp } from '@/src/i18n';
  import { PROFILES } from '@/src/storage/settings';
  import { isAndroid, isExtension, kv } from '@/src/platform/ext';
  import {
    canSync,
    disableSync,
    enableSync,
    exportBackup,
    importSnapshot,
    openBackup,
    readBackup,
    readSyncState,
    SYNC_STATE_KEY,
    syncedData,
    syncNow,
  } from '@/src/storage/backup-client';
  import {
    DEFAULT_SYNC_STATE,
    summarize,
    type BackupFile,
    type Snapshot,
    type SyncMeta,
    type SyncState,
  } from '@/src/storage/backup-core';

  const field =
    'min-w-0 rounded-xl bg-surface-2 px-3 py-2 text-[13.5px] ring-1 ring-line ring-inset outline-none placeholder:text-subtle focus:shadow-ring';
  const primary =
    'rounded-xl bg-brand px-3.5 py-2 text-[13px] font-medium text-on-brand transition-colors hover:bg-brand-strong disabled:cursor-not-allowed disabled:opacity-50';
  const secondary =
    'rounded-xl px-3.5 py-2 text-[13px] font-medium text-muted ring-1 ring-line transition-colors ring-inset hover:bg-surface-2 hover:text-fg disabled:cursor-not-allowed disabled:opacity-50';

  // ── Export ──────────────────────────────────────────────────────────────────
  let encrypt = $state(true);
  let password = $state('');
  let confirm = $state('');
  let exporting = $state(false);
  let exported = $state<string | null>(null);
  let exportError = $state<string | null>(null);

  const exportProblem = $derived(
    !encrypt ? null : password.length < 8 ? t('backup_password_short', { n: 8 }) : password !== confirm ? t('backup_password_mismatch') : null,
  );

  async function doExport(e: SubmitEvent) {
    e.preventDefault();
    if (exportProblem) return;
    exporting = true;
    exportError = exported = null;
    try {
      exported = await exportBackup(encrypt ? password : undefined);
      password = confirm = '';
    } catch (err) {
      exportError = errorMessage(err);
    } finally {
      exporting = false;
    }
  }

  // ── Import ──────────────────────────────────────────────────────────────────
  let input = $state<HTMLInputElement | null>(null);
  // Raw: these go to storage as they are, and Svelte proxies do not serialise.
  let picked = $state.raw<{ name: string; file: BackupFile } | null>(null);
  let importPassword = $state('');
  let pending = $state.raw<Snapshot | null>(null);
  let importing = $state(false);
  let imported = $state(false);
  let importError = $state<string | null>(null);
  const preview = $derived(pending ? summarize(pending) : null);

  function resetImport() {
    picked = pending = null;
    importPassword = '';
    importError = null;
    if (input) input.value = '';
  }

  async function pick() {
    const f = input?.files?.[0];
    resetImport();
    imported = false;
    if (!f) return;
    try {
      const file = await readBackup(f);
      picked = { name: f.name, file };
      if (!file.encrypted) pending = await openBackup(file);
    } catch (err) {
      importError = errorMessage(err);
    }
  }

  async function unlock(e: SubmitEvent) {
    e.preventDefault();
    if (!picked) return;
    importing = true;
    importError = null;
    try {
      pending = await openBackup(picked.file, importPassword);
    } catch (err) {
      importError = errorMessage(err);
    } finally {
      importing = false;
    }
  }

  async function restore() {
    if (!pending) return;
    importing = true;
    importError = null;
    try {
      await importSnapshot(pending);
      resetImport();
      imported = true;
    } catch (err) {
      importError = errorMessage(err);
    } finally {
      importing = false;
    }
  }

  // ── Sync ────────────────────────────────────────────────────────────────────
  let sync = $state<SyncState>({ ...DEFAULT_SYNC_STATE });
  /** Data another browser already put in the account, while the user chooses what to keep. */
  let choosing = $state<SyncMeta | null>(null);
  let syncBusy = $state(false);
  let syncError = $state<string | null>(null);
  // The design preview shows the switch working.
  const available = canSync() || !isExtension;

  /** false while the organisation's policy turns sync off (`allowSync`). */
  let syncAllowed = $state(true);

  onMount(() => {
    const load = async () => {
      [sync, syncAllowed] = await Promise.all([readSyncState(), getPolicy().then((p) => p.allowSync)]);
    };
    void load();
    return kv.watch((changes) => {
      if (SYNC_STATE_KEY in changes || 'managed' in changes) void load();
    });
  });

  async function run(job: () => Promise<void>) {
    syncBusy = true;
    syncError = null;
    try {
      await job();
    } catch (err) {
      syncError = errorMessage(err);
    } finally {
      syncBusy = false;
      sync = await readSyncState();
    }
  }

  async function toggleSync(on: boolean) {
    if (!on) {
      choosing = null;
      await run(disableSync);
      return;
    }
    const existing = await syncedData().catch(() => null);
    if (existing) choosing = existing;
    else await run(() => enableSync('push'));
  }

  async function start(mode: 'push' | 'pull') {
    choosing = null;
    await run(() => enableSync(mode));
  }
</script>

<section id="backup" class="scroll-mt-6 rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
  <div class="px-6 pt-5 pb-3">
    <h2 class="flex items-center gap-2 text-[15px] font-semibold"><Icon name="archive" size={16} /> {t('backup_title')}</h2>
    <p class="mt-0.5 text-[13px] text-muted">
      {t('backup_body')}
    </p>
  </div>

  <form class="flex flex-col gap-3 border-t border-line px-6 py-4" onsubmit={doExport}>
    <div class="flex items-center gap-4">
      <div class="flex-1">
        <div class="text-[14px] font-medium">{t('backup_protect')}</div>
        <div class="text-[13px] text-muted">
          {t('backup_protect_text')}
        </div>
      </div>
      <Toggle label={t('backup_protect')} checked={encrypt} onchange={(v) => (encrypt = v)} />
    </div>
    {#if encrypt}
      <div class="flex flex-wrap gap-3">
        <input bind:value={password} type="password" autocomplete="new-password" placeholder={t('backup_password')} aria-label={t('backup_password_label')} class={[field, 'w-full sm:w-56']} />
        <input bind:value={confirm} type="password" autocomplete="new-password" placeholder={t('backup_repeat')} aria-label={t('backup_repeat_label')} class={[field, 'w-full sm:w-56']} />
      </div>
    {/if}
    <div class="flex items-center gap-3">
      <button type="submit" class={primary} disabled={exporting || !!exportProblem}>{exporting ? t('backup_preparing') : t('backup_export')}</button>
      {#if encrypt && password && exportProblem}<span class="text-[12.5px] text-subtle">{exportProblem}</span>{/if}
      {#if exported}<span class="flex items-center gap-1 text-[12.5px] text-ok"><Icon name="check" size={14} /> {t('backup_saved_as', { name: exported })}</span>{/if}
      {#if exportError}<span class="text-[12.5px] text-off">{exportError}</span>{/if}
    </div>
  </form>

  <div class="flex flex-col gap-3 border-t border-line px-6 py-4">
    <div>
      <div class="text-[14px] font-medium">{t('backup_restore')}</div>
      <div class="text-[13px] text-muted">{t('backup_restore_text')}</div>
    </div>
    <div class="flex items-center gap-3">
      <input bind:this={input} type="file" accept=".json,application/json" class="hidden" onchange={pick} aria-label={t('backup_file')} />
      <button type="button" class={secondary} onclick={() => input?.click()} disabled={importing}>{t('backup_choose')}</button>
      {#if picked}<span class="truncate text-[12.5px] text-subtle">{picked.name}</span>{/if}
      {#if imported}<span class="flex items-center gap-1 text-[12.5px] text-ok"><Icon name="check" size={14} /> {t('backup_restored')}</span>{/if}
    </div>

    {#if picked?.file.encrypted && !pending}
      <form class="flex items-center gap-3" onsubmit={unlock}>
        <input bind:value={importPassword} type="password" autocomplete="current-password" placeholder={t('backup_password_label')} aria-label={t('backup_password_of')} class={[field, 'w-full sm:w-56']} />
        <button type="submit" class={primary} disabled={!importPassword || importing}>{importing ? t('backup_opening') : t('backup_open')}</button>
      </form>
    {/if}

    {#if pending && preview}
      <div class="rounded-xl bg-surface-2 px-4 py-3 text-[13px] ring-1 ring-line ring-inset" role="region" aria-label={t('backup_contents')}>
        <div class="font-medium">{t('backup_holds')}</div>
        <ul class="mt-1 list-disc pl-5 text-muted">
          <li>{t('backup_holds_settings', { level: PROFILES.find((p) => p.id === pending!.settings.defaultProfile)?.label ?? pending.settings.defaultProfile })}</li>
          <li>
            {tp('backup_holds_sites', preview.sites)}{#if preview.pausedSites}, {tp('backup_holds_paused', preview.pausedSites)}{/if}{#if preview.hiddenElements}, {tp('backup_holds_hidden', preview.hiddenElements)}{/if}
          </li>
          <li>{tp('backup_holds_lists', preview.lists)}</li>
          <li>{tp('backup_holds_filters', preview.myFilters)}, {tp('backup_holds_subscriptions', preview.subscriptions)}</li>
        </ul>
        <div class="mt-3 flex gap-2">
          <button type="button" class={primary} onclick={restore} disabled={importing}>{importing ? t('backup_restoring') : t('backup_replace')}</button>
          <button type="button" class={secondary} onclick={resetImport} disabled={importing}>{t('cancel')}</button>
        </div>
      </div>
    {/if}
    {#if importError}<p class="text-[12.5px] text-off" role="alert">{importError}</p>{/if}
  </div>

  <UblockImport {primary} {secondary} />
</section>

<section id="sync" class="scroll-mt-6 rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
  <div class="flex items-center gap-4 px-6 py-4">
    <div class="flex-1">
      <div class="flex items-center gap-2 text-[14px] font-medium"><Icon name="cloud" size={16} /> {t('sync_title')}</div>
      <div class="text-[13px] text-muted">
        {t('sync_text')}
      </div>
      {#if !available}
        <div class="mt-1 text-[12.5px] text-warn">{t(isAndroid ? 'sync_unavailable_android' : 'sync_unavailable')}</div>
      {:else if !syncAllowed}
        <div class="mt-1 text-[12.5px] text-muted">{t('managed_sync_off')}</div>
        <ManagedNote class="mt-1" />
      {:else if sync.enabled}
        <div class="mt-1 flex items-center gap-3 text-[12.5px]">
          {#if sync.error}
            <span class="text-off">{sync.errorText ? showText(sync.errorText) : sync.error}</span>
          {:else if sync.syncedAt}
            <span class="text-subtle">{t('sync_last', { when: ago(sync.syncedAt) })}</span>
          {:else}
            <span class="text-subtle">{t('sync_waiting')}</span>
          {/if}
          <button type="button" class="font-medium text-brand hover:underline disabled:opacity-50" onclick={() => run(syncNow)} disabled={syncBusy}>{t('sync_now')}</button>
        </div>
      {/if}
      {#if syncError && !sync.error}<div class="mt-1 text-[12.5px] text-off">{syncError}</div>{/if}
    </div>
    <Toggle
      label={t('sync_title')}
      checked={syncAllowed && (sync.enabled || !!choosing)}
      disabled={!available || !syncAllowed || syncBusy}
      onchange={toggleSync}
    />
  </div>
  {#if choosing}
    <div class="border-t border-line px-6 py-4 text-[13px]" role="region" aria-label={t('sync_start')}>
      <div class="font-medium">{t('sync_existing', { when: ago(choosing.updatedAt) })}</div>
      <div class="text-muted">{t('sync_which')}</div>
      <div class="mt-3 flex flex-wrap gap-2">
        <button type="button" class={primary} onclick={() => start('pull')} disabled={syncBusy}>{t('sync_pull')}</button>
        <button type="button" class={secondary} onclick={() => start('push')} disabled={syncBusy}>{t('sync_push')}</button>
        <button type="button" class={secondary} onclick={() => (choosing = null)} disabled={syncBusy}>{t('cancel')}</button>
      </div>
    </div>
  {/if}
</section>
