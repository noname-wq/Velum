<script lang="ts">
  import { onMount } from 'svelte';
  import PageHeader from './PageHeader.svelte';
  import Icon from '@/src/ui/components/Icon.svelte';
  import Toggle from '@/src/ui/components/Toggle.svelte';
  import ManagedNote from '@/src/ui/components/ManagedNote.svelte';
  import { getPolicy } from '@/src/storage/managed';
  import { EMPTY_POLICY, listLocked } from '@/src/storage/managed-core';
  import { CATALOG, type FilterList } from '@/src/lists/catalog';
  import { COMPILED, compiledList } from '@/src/lists/compiled';
  import { getListOverrides, isEnabled, setListEnabled } from '@/src/lists/state';
  import { ENGINE_KEY, type EngineStatus } from '@/src/engine/rulesets';
  import { isExtension, kv } from '@/src/platform/ext';
  import { getSettings, KEYS } from '@/src/storage/settings';
  import { ago } from '@/src/ui/format';
  import { fmt, locale, t, tp } from '@/src/i18n';
  import { listDescription, listGroupName, listName } from '@/src/lists/texts';

  /** A catalogue list's name in the interface language, by list id. */
  const nameOf = (id: string) => CATALOG.filter((l) => l.id === id).map(listName)[0] ?? id;
  import { checkUpdatesNow, readUpdateStatus, UPDATE_STATUS_KEY, type UpdateStatus } from '@/src/engine/updates-client';

  let overrides = $state<Record<string, boolean>>({});
  let engine = $state<EngineStatus | null>(null);
  /** The organisation's policy, for the lists it switches on or off. */
  let policy = $state(EMPTY_POLICY);
  let query = $state('');
  let updates = $state<UpdateStatus>({});
  let updatesOn = $state(true);
  let checking = $state(false);
  let checkError = $state<string | null>(null);

  async function loadUpdates() {
    [updates, updatesOn] = await Promise.all([readUpdateStatus(), getSettings().then((s) => s.filterUpdates)]);
  }

  async function checkNow() {
    checking = true;
    checkError = null;
    try {
      updates = await checkUpdatesNow();
    } catch (err) {
      checkError = (err as Error).message;
    } finally {
      checking = false;
    }
  }

  async function load() {
    [overrides, engine, policy] = await Promise.all([getListOverrides(), kv.get<EngineStatus | null>(ENGINE_KEY, null), getPolicy()]);
    if (!isExtension) {
      // Design preview: pretend the browser enabled every list the user wants.
      const wanted = CATALOG.filter((l) => isEnabled(l.id, overrides)).map((l) => compiledList(l.id)?.rulesetId);
      const enabled = wanted.filter((id): id is string => !!id);
      engine = { enabled, overBudget: [], availableRules: 30000 - enabled.reduce((n, id) => n + (COMPILED.lists.find((l) => l.rulesetId === id)?.networkRules ?? 0), 0), error: null, syncedAt: Date.now() };
    }
  }

  onMount(() => {
    void load();
    void loadUpdates();
    return kv.watch((changes) => {
      if (ENGINE_KEY in changes || KEYS.lists in changes) void load();
      if (UPDATE_STATUS_KEY in changes || KEYS.settings in changes) void loadUpdates();
    });
  });

  const skippedNames = $derived(
    (updates.skipped ?? []).map((id) => COMPILED.lists.find((l) => l.rulesetId === id)?.id).map((id) => nameOf(id ?? '')),
  );

  const groups = $derived.by(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<FilterList['category'], FilterList[]>();
    for (const l of CATALOG) {
      if (q && !`${l.name} ${listName(l)} ${listDescription(l)}`.toLowerCase().includes(q)) continue;
      map.set(l.category, [...(map.get(l.category) ?? []), l]);
    }
    return [...map.entries()];
  });

  const builtOn = COMPILED.builtAt
    ? new Date(COMPILED.builtAt).toLocaleDateString(locale(), { dateStyle: 'medium' })
    : null;
  const activeLists = $derived(COMPILED.lists.filter((l) => engine?.enabled.includes(l.rulesetId)));
  const activeRules = $derived(activeLists.reduce((n, l) => n + l.networkRules, 0));
  const activeScriptletSites = $derived(activeLists.reduce((n, l) => n + (l.scriptletHosts ?? 0), 0));
  const overBudgetNames = $derived(
    (engine?.overBudget ?? []).map((id) => nameOf(id ?? '')),
  );

  async function toggle(id: string, value: boolean) {
    await setListEnabled(id, value);
    await load();
  }
</script>

<PageHeader title={t('nav_lists')} subtitle={t('lists_subtitle')}>
  {#snippet actions()}
    <label class="flex w-full items-center sm:w-64 gap-2 rounded-xl bg-surface px-3 py-2 ring-1 ring-line ring-inset focus-within:shadow-ring">
      <Icon name="search" size={16} class="text-subtle" />
      <input bind:value={query} placeholder={t('lists_search')} class="w-full bg-transparent text-[13.5px] outline-none placeholder:text-subtle" />
    </label>
  {/snippet}
</PageHeader>

<section class="mb-6 grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
  <div class="rounded-2xl bg-surface px-5 py-4 shadow-card ring-1 ring-line ring-inset">
    <div class="text-[12px] font-medium text-muted">{t('lists_active_rules')}</div>
    <div class="mt-1 text-[22px] font-semibold tabular-nums">{fmt(activeRules)}</div>
  </div>
  <div class="rounded-2xl bg-surface px-5 py-4 shadow-card ring-1 ring-line ring-inset" title={engine?.unlimited ? t('lists_budget_unlimited_hint') : undefined}>
    <div class="text-[12px] font-medium text-muted">{t('lists_budget_left')}</div>
    <div class="mt-1 text-[22px] font-semibold tabular-nums">
      {engine?.unlimited ? t('lists_budget_unlimited') : engine?.availableRules != null ? fmt(engine.availableRules) : '—'}
    </div>
  </div>
  <div class="rounded-2xl bg-surface px-5 py-4 shadow-card ring-1 ring-line ring-inset" title={t('lists_scriptlet_sites_hint')}>
    <div class="text-[12px] font-medium text-muted">{t('lists_scriptlet_sites')}</div>
    <div class="mt-1 text-[22px] font-semibold tabular-nums">{fmt(activeScriptletSites)}</div>
  </div>
  <div class="rounded-2xl bg-surface px-5 py-4 shadow-card ring-1 ring-line ring-inset">
    <div class="text-[12px] font-medium text-muted">{t('lists_compiled')}</div>
    <div class="mt-1 text-[22px] font-semibold">{builtOn ?? t('lists_not_yet')}</div>
  </div>
</section>

<section class="mb-6 flex flex-wrap items-center gap-4 rounded-2xl bg-surface px-5 py-4 shadow-card ring-1 ring-line ring-inset" aria-label={t('lists_updates')}>
  <div class={['grid size-9 shrink-0 place-items-center rounded-xl', updatesOn && updates.createdAt ? 'bg-ok-soft text-ok' : 'bg-surface-3 text-muted']}>
    <Icon name="refresh" size={17} />
  </div>
  <div class="min-w-48 flex-1">
    <div class="text-[14px] font-medium">{t('lists_updates')}</div>
    <p class="mt-0.5 text-[13px] text-muted" id="update-summary">
      {#if !updatesOn}
        {t('lists_updates_off')}
      {:else if updates.createdAt}
        {t('lists_updated', { when: ago(updates.createdAt), added: fmt(updates.rules ?? 0), removed: fmt(updates.disabled ?? 0), lists: tp('n_in_lists', updates.lists ?? 0) })}
      {:else if updates.outcome === 'unavailable'}
        {t('lists_updates_none', { date: builtOn ?? t('lists_release') })}
      {:else}
        {t('lists_updates_regular', { date: builtOn ?? t('lists_release') })}
      {/if}
      {#if updatesOn && updates.checkedAt}
        <span class="text-subtle">{t('lists_last_checked', { when: ago(updates.checkedAt) })}</span>
      {/if}
    </p>
    {#if updatesOn && (checkError || (updates.outcome === 'error' && updates.error))}
      <p class="mt-1 text-[12.5px] text-off" id="update-error">{checkError ?? updates.error}</p>
    {/if}
    {#if updatesOn && skippedNames.length}
      <p class="mt-1 text-[12.5px] text-warn">{t('lists_skipped', { lists: skippedNames.join(', ') })}</p>
    {/if}
  </div>
  <button
    type="button"
    onclick={checkNow}
    disabled={!updatesOn || checking}
    class="shrink-0 rounded-xl bg-surface-2 px-3.5 py-2 text-[13px] font-medium ring-1 ring-line ring-inset transition-colors hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-50"
  >{checking ? t('lists_checking') : t('lists_check_now')}</button>
</section>

{#if engine?.error}
  <div class="mb-6 flex items-start gap-3 rounded-xl bg-off-soft px-4 py-3 text-[13px] ring-1 ring-off/30 ring-inset">
    <Icon name="info" size={17} class="mt-0.5 shrink-0 text-off" />
    <p><b>{t('lists_rejected')}</b> {engine.error}</p>
  </div>
{/if}
{#if overBudgetNames.length}
  <div class="mb-6 flex items-start gap-3 rounded-xl bg-warn-soft px-4 py-3 text-[13px] ring-1 ring-warn/30 ring-inset">
    <Icon name="info" size={17} class="mt-0.5 shrink-0 text-warn" />
    <p>
      <b>{t('lists_over_budget', { lists: overBudgetNames.join(', ') })}</b> {t('lists_over_budget_body')}
    </p>
  </div>
{/if}

{#each groups as [category, lists] (category)}
  <section class="mb-7">
    <h2 class="mb-3 text-[12px] font-semibold tracking-wide text-muted uppercase">{listGroupName(category)}</h2>
    <div class="divide-y divide-line overflow-hidden rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
      {#each lists as l (l.id)}
        {@const c = compiledList(l.id)}
        {@const on = isEnabled(l.id, overrides)}
        {@const live = !!c && !!engine?.enabled.includes(c.rulesetId)}
        <div class="flex items-center gap-4 px-5 py-4">
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2">
              <span class="text-[14px] font-medium">{listName(l)}</span>
              {#if live}
                <span class="rounded-md bg-ok-soft px-1.5 py-px text-[10.5px] font-medium text-ok">{t('lists_active')}</span>
              {:else if !c}
                <span class="rounded-md bg-surface-3 px-1.5 py-px text-[10.5px] font-medium text-muted">{t('lists_not_in_build')}</span>
              {/if}
            </div>
            <p class="mt-0.5 text-[13px] text-muted">{listDescription(l)}</p>
            {#if listLocked(policy, l.id)}<ManagedNote class="mt-1" />{/if}
            {#if c}
              <p class="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-[12px] text-subtle tabular-nums">
                <span title={t('lists_filters_hint')}>{tp('n_filters', c.networkFilters)} → {tp('n_rules', c.networkRules)}</span>
                {#if c.genericSelectors + (c.lazyGenericSelectors ?? 0) + c.specificSelectors + (c.proceduralSelectors ?? 0)}
                  <span>{tp('n_hiding_rules', c.genericSelectors + (c.lazyGenericSelectors ?? 0) + c.specificSelectors + (c.proceduralSelectors ?? 0))}</span>
                {/if}
                {#if c.scriptletCalls}
                  <span title={t('lists_scriptlets_hint')}>{t('lists_scriptlets_on', { scriptlets: tp('n_scriptlets', c.scriptletCalls), sites: tp('n_sites', c.scriptletHosts) })}</span>
                {/if}
                {#if c.redirectRules}
                  <span title={t('lists_redirects_hint')}>{tp('n_redirects', c.redirectRules)}</span>
                {/if}
              </p>
            {/if}
          </div>
          {#if l.homepage}
            <a href={l.homepage} target="_blank" rel="noreferrer" class="text-subtle transition-colors hover:text-fg" title={t('lists_homepage')}>
              <Icon name="external" size={16} />
            </a>
          {/if}
          <Toggle label={t('lists_enable', { name: listName(l) })} checked={on} disabled={!c || listLocked(policy, l.id)} onchange={(v) => toggle(l.id, v)} />
        </div>
      {/each}
    </div>
  </section>
{:else}
  <p class="py-16 text-center text-[14px] text-muted">{t('lists_no_match', { query })}</p>
{/each}
