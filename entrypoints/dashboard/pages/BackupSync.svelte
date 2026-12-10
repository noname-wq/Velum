<script lang="ts">
  import { onMount } from 'svelte';
  import Toggle from '@/src/ui/components/Toggle.svelte';
  import Icon from '@/src/ui/components/Icon.svelte';
  import { ago, plural } from '@/src/ui/format';
  import { isExtension, kv } from '@/src/platform/ext';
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
    BackupPasswordError,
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
    !encrypt ? null : password.length < 8 ? 'Use at least 8 characters' : password !== confirm ? 'The passwords do not match' : null,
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
      exportError = (err as Error).message;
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
      importError = (err as Error).message;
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
      importError = err instanceof BackupPasswordError ? err.message : (err as Error).message;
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
      importError = (err as Error).message;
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

  onMount(() => {
    const load = async () => (sync = await readSyncState());
    void load();
    return kv.watch((changes) => {
      if (SYNC_STATE_KEY in changes) void load();
    });
  });

  async function run(job: () => Promise<void>) {
    syncBusy = true;
    syncError = null;
    try {
      await job();
    } catch (err) {
      syncError = (err as Error).message;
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
    <h2 class="flex items-center gap-2 text-[15px] font-semibold"><Icon name="archive" size={16} /> Backup</h2>
    <p class="mt-0.5 text-[13px] text-muted">
      Your settings, sites, list choices and filters in one file, to move to another browser or keep safe. Counters
      and the request log stay on this device.
    </p>
  </div>

  <form class="flex flex-col gap-3 border-t border-line px-6 py-4" onsubmit={doExport}>
    <div class="flex items-center gap-4">
      <div class="flex-1">
        <div class="text-[14px] font-medium">Protect with a password</div>
        <div class="text-[13px] text-muted">
          Encrypts the file (AES-256). The file lists the sites you changed settings for, so keep this on unless you
          need to read the file. A lost password cannot be recovered.
        </div>
      </div>
      <Toggle label="Protect with a password" checked={encrypt} onchange={(v) => (encrypt = v)} />
    </div>
    {#if encrypt}
      <div class="flex flex-wrap gap-3">
        <input bind:value={password} type="password" autocomplete="new-password" placeholder="Password" aria-label="Backup password" class={[field, 'w-56']} />
        <input bind:value={confirm} type="password" autocomplete="new-password" placeholder="Repeat password" aria-label="Repeat backup password" class={[field, 'w-56']} />
      </div>
    {/if}
    <div class="flex items-center gap-3">
      <button type="submit" class={primary} disabled={exporting || !!exportProblem}>{exporting ? 'Preparing…' : 'Export backup'}</button>
      {#if encrypt && password && exportProblem}<span class="text-[12.5px] text-subtle">{exportProblem}</span>{/if}
      {#if exported}<span class="flex items-center gap-1 text-[12.5px] text-ok"><Icon name="check" size={14} /> Saved as {exported}</span>{/if}
      {#if exportError}<span class="text-[12.5px] text-off">{exportError}</span>{/if}
    </div>
  </form>

  <div class="flex flex-col gap-3 border-t border-line px-6 py-4">
    <div>
      <div class="text-[14px] font-medium">Restore from a backup</div>
      <div class="text-[13px] text-muted">Replaces your current settings, sites, list choices and filters with the backup's. Subscribed lists download again.</div>
    </div>
    <div class="flex items-center gap-3">
      <input bind:this={input} type="file" accept=".json,application/json" class="hidden" onchange={pick} aria-label="Backup file" />
      <button type="button" class={secondary} onclick={() => input?.click()} disabled={importing}>Choose file…</button>
      {#if picked}<span class="truncate text-[12.5px] text-subtle">{picked.name}</span>{/if}
      {#if imported}<span class="flex items-center gap-1 text-[12.5px] text-ok"><Icon name="check" size={14} /> Restored</span>{/if}
    </div>

    {#if picked?.file.encrypted && !pending}
      <form class="flex items-center gap-3" onsubmit={unlock}>
        <input bind:value={importPassword} type="password" autocomplete="current-password" placeholder="Backup password" aria-label="Password of the backup" class={[field, 'w-56']} />
        <button type="submit" class={primary} disabled={!importPassword || importing}>{importing ? 'Opening…' : 'Open'}</button>
      </form>
    {/if}

    {#if pending && preview}
      <div class="rounded-xl bg-surface-2 px-4 py-3 text-[13px] ring-1 ring-line ring-inset" role="region" aria-label="Backup contents">
        <div class="font-medium">This backup holds</div>
        <ul class="mt-1 list-disc pl-5 text-muted">
          <li>Settings, with default protection level “{pending.settings.defaultProfile}”</li>
          <li>
            {plural(preview.sites, 'site', 'sites')} with their own settings{#if preview.pausedSites}, {plural(preview.pausedSites, 'paused', 'paused')}{/if}{#if preview.hiddenElements}, {plural(preview.hiddenElements, 'hidden element', 'hidden elements')}{/if}
          </li>
          <li>{plural(preview.lists, 'filter list', 'filter lists')} switched from the default</li>
          <li>{plural(preview.myFilters, 'filter', 'filters')} in My filters, {plural(preview.subscriptions, 'subscription', 'subscriptions')}</li>
        </ul>
        <div class="mt-3 flex gap-2">
          <button type="button" class={primary} onclick={restore} disabled={importing}>{importing ? 'Restoring…' : 'Replace my settings'}</button>
          <button type="button" class={secondary} onclick={resetImport} disabled={importing}>Cancel</button>
        </div>
      </div>
    {/if}
    {#if importError}<p class="text-[12.5px] text-off" role="alert">{importError}</p>{/if}
  </div>
</section>

<section id="sync" class="scroll-mt-6 rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
  <div class="flex items-center gap-4 px-6 py-4">
    <div class="flex-1">
      <div class="flex items-center gap-2 text-[14px] font-medium"><Icon name="cloud" size={16} /> Sync across browsers</div>
      <div class="text-[13px] text-muted">
        Keeps the same settings, sites, list choices and filters in every browser signed in to your browser account.
        They are stored with your browser's sync service; Velum has no server and adds no identifiers. Turning sync
        off removes Velum's data from the account.
      </div>
      {#if !available}
        <div class="mt-1 text-[12.5px] text-warn">This browser does not offer sync to extensions.</div>
      {:else if sync.enabled}
        <div class="mt-1 flex items-center gap-3 text-[12.5px]">
          {#if sync.error}
            <span class="text-off">{sync.error}</span>
          {:else if sync.syncedAt}
            <span class="text-subtle">Last synced {ago(sync.syncedAt)}</span>
          {:else}
            <span class="text-subtle">Waiting to sync…</span>
          {/if}
          <button type="button" class="font-medium text-brand hover:underline disabled:opacity-50" onclick={() => run(syncNow)} disabled={syncBusy}>Sync now</button>
        </div>
      {/if}
      {#if syncError && !sync.error}<div class="mt-1 text-[12.5px] text-off">{syncError}</div>{/if}
    </div>
    <Toggle label="Sync across browsers" checked={sync.enabled || !!choosing} disabled={!available || syncBusy} onchange={toggleSync} />
  </div>
  {#if choosing}
    <div class="border-t border-line px-6 py-4 text-[13px]" role="region" aria-label="Start sync">
      <div class="font-medium">Your account already has Velum settings, synced {ago(choosing.updatedAt)}.</div>
      <div class="text-muted">Which should every browser use?</div>
      <div class="mt-3 flex flex-wrap gap-2">
        <button type="button" class={primary} onclick={() => start('pull')} disabled={syncBusy}>Use the synced settings</button>
        <button type="button" class={secondary} onclick={() => start('push')} disabled={syncBusy}>Replace them with this browser's</button>
        <button type="button" class={secondary} onclick={() => (choosing = null)} disabled={syncBusy}>Cancel</button>
      </div>
    </div>
  {/if}
</section>
