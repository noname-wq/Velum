<script lang="ts">
  import { onMount } from 'svelte';
  import PageHeader from './PageHeader.svelte';
  import Icon from '@/src/ui/components/Icon.svelte';
  import Toggle from '@/src/ui/components/Toggle.svelte';
  import { CATALOG, CATEGORY_LABELS, type FilterList } from '@/src/lists/catalog';
  import { COMPILED, compiledList } from '@/src/lists/compiled';
  import { getListOverrides, isEnabled, setListEnabled } from '@/src/lists/state';
  import { ENGINE_KEY, type EngineStatus } from '@/src/engine/rulesets';
  import { isExtension, kv } from '@/src/platform/ext';
  import { getSettings, KEYS } from '@/src/storage/settings';
  import { checkUpdatesNow, readUpdateStatus, UPDATE_STATUS_KEY, type UpdateStatus } from '@/src/engine/updates-client';

  let overrides = $state<Record<string, boolean>>({});
  let engine = $state<EngineStatus | null>(null);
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
    [overrides, engine] = await Promise.all([getListOverrides(), kv.get<EngineStatus | null>(ENGINE_KEY, null)]);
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
      if (ENGINE_KEY in changes) void load();
      if (UPDATE_STATUS_KEY in changes || KEYS.settings in changes) void loadUpdates();
    });
  });

  /** “3 hours ago”, “yesterday”: how long ago a time was. */
  const ago = (t: number) => {
    const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
    const s = Math.round((t - Date.now()) / 1000);
    if (Math.abs(s) < 60) return rtf.format(0, 'second');
    if (Math.abs(s) < 3600) return rtf.format(Math.round(s / 60), 'minute');
    if (Math.abs(s) < 86400) return rtf.format(Math.round(s / 3600), 'hour');
    return rtf.format(Math.round(s / 86400), 'day');
  };
  const skippedNames = $derived(
    (updates.skipped ?? []).map((id) => COMPILED.lists.find((l) => l.rulesetId === id)?.id).map((id) => CATALOG.find((l) => l.id === id)?.name ?? id),
  );

  const groups = $derived.by(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<FilterList['category'], FilterList[]>();
    for (const l of CATALOG) {
      if (q && !`${l.name} ${l.description}`.toLowerCase().includes(q)) continue;
      map.set(l.category, [...(map.get(l.category) ?? []), l]);
    }
    return [...map.entries()];
  });

  const fmt = (n: number) => n.toLocaleString();
  const plural = (n: number, one: string, many: string) => `${fmt(n)} ${n === 1 ? one : many}`;
  const builtOn = COMPILED.builtAt
    ? new Date(COMPILED.builtAt).toLocaleDateString(undefined, { dateStyle: 'medium' })
    : null;
  const activeLists = $derived(COMPILED.lists.filter((l) => engine?.enabled.includes(l.rulesetId)));
  const activeRules = $derived(activeLists.reduce((n, l) => n + l.networkRules, 0));
  const activeScriptletSites = $derived(activeLists.reduce((n, l) => n + (l.scriptletHosts ?? 0), 0));
  const overBudgetNames = $derived(
    (engine?.overBudget ?? []).map((id) => CATALOG.find((l) => l.id === id)?.name ?? id),
  );

  async function toggle(id: string, value: boolean) {
    await setListEnabled(id, value);
    await load();
  }
</script>

<PageHeader title="Filter lists" subtitle="Curated, community-maintained lists, compiled into native browser rules.">
  {#snippet actions()}
    <label class="flex w-64 items-center gap-2 rounded-xl bg-surface px-3 py-2 ring-1 ring-line ring-inset focus-within:shadow-ring">
      <Icon name="search" size={16} class="text-subtle" />
      <input bind:value={query} placeholder="Search lists" class="w-full bg-transparent text-[13.5px] outline-none placeholder:text-subtle" />
    </label>
  {/snippet}
</PageHeader>

<section class="mb-6 grid grid-cols-4 gap-4">
  <div class="rounded-2xl bg-surface px-5 py-4 shadow-card ring-1 ring-line ring-inset">
    <div class="text-[12px] font-medium text-muted">Active network rules</div>
    <div class="mt-1 text-[22px] font-semibold tabular-nums">{fmt(activeRules)}</div>
  </div>
  <div class="rounded-2xl bg-surface px-5 py-4 shadow-card ring-1 ring-line ring-inset">
    <div class="text-[12px] font-medium text-muted">Rule budget left</div>
    <div class="mt-1 text-[22px] font-semibold tabular-nums">{engine?.availableRules != null ? fmt(engine.availableRules) : '—'}</div>
  </div>
  <div class="rounded-2xl bg-surface px-5 py-4 shadow-card ring-1 ring-line ring-inset" title="Sites where scriptlets neutralise ad, anti-adblock or tracking code inside the page">
    <div class="text-[12px] font-medium text-muted">Sites with scriptlets</div>
    <div class="mt-1 text-[22px] font-semibold tabular-nums">{fmt(activeScriptletSites)}</div>
  </div>
  <div class="rounded-2xl bg-surface px-5 py-4 shadow-card ring-1 ring-line ring-inset">
    <div class="text-[12px] font-medium text-muted">Lists compiled</div>
    <div class="mt-1 text-[22px] font-semibold">{builtOn ?? 'Not yet'}</div>
  </div>
</section>

<section class="mb-6 flex items-center gap-4 rounded-2xl bg-surface px-5 py-4 shadow-card ring-1 ring-line ring-inset" aria-label="Filter updates">
  <div class={['grid size-9 shrink-0 place-items-center rounded-xl', updatesOn && updates.createdAt ? 'bg-ok-soft text-ok' : 'bg-surface-3 text-muted']}>
    <Icon name="refresh" size={17} />
  </div>
  <div class="min-w-0 flex-1">
    <div class="text-[14px] font-medium">Filter updates</div>
    <p class="mt-0.5 text-[13px] text-muted" id="update-summary">
      {#if !updatesOn}
        Off. Lists change only with new versions of Velum. Turn updates on in Settings.
      {:else if updates.createdAt}
        Lists updated {ago(updates.createdAt)}: {fmt(updates.rules ?? 0)} rules added, {fmt(updates.disabled ?? 0)} replaced or removed, in {plural(updates.lists ?? 0, 'list', 'lists')}.
      {:else if updates.outcome === 'unavailable'}
        No updates are published for this build yet. The lists are as compiled on {builtOn ?? 'release'}.
      {:else}
        Signed list updates are checked once a day; the lists are as compiled on {builtOn ?? 'release'}.
      {/if}
      {#if updatesOn && updates.checkedAt}
        <span class="text-subtle">Last checked {ago(updates.checkedAt)}.</span>
      {/if}
    </p>
    {#if updatesOn && (checkError || (updates.outcome === 'error' && updates.error))}
      <p class="mt-1 text-[12.5px] text-off" id="update-error">{checkError ?? updates.error}</p>
    {/if}
    {#if updatesOn && skippedNames.length}
      <p class="mt-1 text-[12.5px] text-warn">Network changes for {skippedNames.join(', ')} did not fit the update budget; their bundled rules stay in use.</p>
    {/if}
  </div>
  <button
    type="button"
    onclick={checkNow}
    disabled={!updatesOn || checking}
    class="shrink-0 rounded-xl bg-surface-2 px-3.5 py-2 text-[13px] font-medium ring-1 ring-line ring-inset transition-colors hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-50"
  >{checking ? 'Checking…' : 'Check now'}</button>
</section>

{#if engine?.error}
  <div class="mb-6 flex items-start gap-3 rounded-xl bg-off-soft px-4 py-3 text-[13px] ring-1 ring-off/30 ring-inset">
    <Icon name="info" size={17} class="mt-0.5 shrink-0 text-off" />
    <p><b>The browser rejected a rule update.</b> {engine.error}</p>
  </div>
{/if}
{#if overBudgetNames.length}
  <div class="mb-6 flex items-start gap-3 rounded-xl bg-warn-soft px-4 py-3 text-[13px] ring-1 ring-warn/30 ring-inset">
    <Icon name="info" size={17} class="mt-0.5 shrink-0 text-warn" />
    <p>
      <b>Not enough rule budget for {overBudgetNames.join(', ')}.</b> The browser limits how many rules
      extensions may use. Turn off a list you need less to make room.
    </p>
  </div>
{/if}

{#each groups as [category, lists] (category)}
  <section class="mb-7">
    <h2 class="mb-3 text-[12px] font-semibold tracking-wide text-muted uppercase">{CATEGORY_LABELS[category]}</h2>
    <div class="divide-y divide-line overflow-hidden rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
      {#each lists as l (l.id)}
        {@const c = compiledList(l.id)}
        {@const on = isEnabled(l.id, overrides)}
        {@const live = !!c && !!engine?.enabled.includes(c.rulesetId)}
        <div class="flex items-center gap-4 px-5 py-4">
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2">
              <span class="text-[14px] font-medium">{l.name}</span>
              {#if live}
                <span class="rounded-md bg-ok-soft px-1.5 py-px text-[10.5px] font-medium text-ok">Active</span>
              {:else if !c}
                <span class="rounded-md bg-surface-3 px-1.5 py-px text-[10.5px] font-medium text-muted">Not in this build</span>
              {/if}
            </div>
            <p class="mt-0.5 text-[13px] text-muted">{l.description}</p>
            {#if c}
              <p class="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-[12px] text-subtle tabular-nums">
                <span title="Source filters compiled into native rules">{plural(c.networkFilters, 'filter', 'filters')} → {plural(c.networkRules, 'rule', 'rules')}</span>
                {#if c.genericSelectors + (c.lazyGenericSelectors ?? 0) + c.specificSelectors + (c.proceduralSelectors ?? 0)}
                  <span>{plural(c.genericSelectors + (c.lazyGenericSelectors ?? 0) + c.specificSelectors + (c.proceduralSelectors ?? 0), 'element-hiding rule', 'element-hiding rules')}</span>
                {/if}
                {#if c.scriptletCalls}
                  <span title="Small scripts that run inside the page to neutralise ads, anti-adblock walls and trackers">{plural(c.scriptletCalls, 'scriptlet', 'scriptlets')} on {plural(c.scriptletHosts, 'site', 'sites')}</span>
                {/if}
                {#if c.redirectRules}
                  <span title="Requests answered with a harmless stand-in resource instead of being blocked, so pages that depend on them keep working">{plural(c.redirectRules, 'redirect', 'redirects')}</span>
                {/if}
              </p>
            {/if}
          </div>
          {#if l.homepage}
            <a href={l.homepage} target="_blank" rel="noreferrer" class="text-subtle transition-colors hover:text-fg" title="Homepage">
              <Icon name="external" size={16} />
            </a>
          {/if}
          <Toggle label={`Enable ${l.name}`} checked={on} disabled={!c} onchange={(v) => toggle(l.id, v)} />
        </div>
      {/each}
    </div>
  </section>
{:else}
  <p class="py-16 text-center text-[14px] text-muted">No lists match “{query}”.</p>
{/each}
