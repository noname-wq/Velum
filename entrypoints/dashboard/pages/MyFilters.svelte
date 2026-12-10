<script lang="ts">
  import { onMount, tick } from 'svelte';
  import PageHeader from './PageHeader.svelte';
  import Icon from '@/src/ui/components/Icon.svelte';
  import Toggle from '@/src/ui/components/Toggle.svelte';
  import ManagedNote from '@/src/ui/components/ManagedNote.svelte';
  import { getPolicy } from '@/src/storage/managed';
  import { ago } from '@/src/ui/format';
  import { errorMessage, showText, t, tp, type Text } from '@/src/i18n';
  import { kv } from '@/src/platform/ext';
  import { highlightLine, type TokenKind } from '@/src/engine/filter-highlight';
  import {
    compiledCounts,
    isUserDataKey,
    MINE,
    USER_STATUS_KEY,
    userRulesetId,
    type CompiledFilters,
    type Problem,
    type StoredSource,
    type UserFilterSettings,
    type UserRulesStatus,
  } from '@/src/engine/user-filters-core';
  import {
    addSubscription,
    getUserFilters,
    lint,
    readRulesStatus,
    readSource,
    refreshIfStale,
    removeSubscription,
    saveMine,
    setMineEnabled,
    setSubscriptionEnabled,
    testOnTab,
    updateSubscriptions,
    USER_FILTERS_KEY,
    type TestReport,
  } from '@/src/engine/user-filters-client';
  import { loggedTabs, watchLogs, type LoggedTab } from '@/src/engine/request-log-client';

  let settings = $state<UserFilterSettings | null>(null);
  let sources = $state<Record<string, StoredSource>>({});
  let status = $state<UserRulesStatus | null>(null);
  /** false while the organisation's policy turns the user's own filters off (`allowCustomFilters`). */
  let customAllowed = $state(true);

  // ── Editor ────────────────────────────────────────────────────────────────
  let text = $state('');
  let saved = $state('');
  let draft = $state<CompiledFilters | null>(null);
  let linting = $state(false);
  let saving = $state(false);
  let saveError = $state<string | null>(null);
  let textarea = $state<HTMLTextAreaElement | null>(null);
  /** The stored text has been read; until then the editor is read-only. */
  let loaded = $state(false);
  let scroller = $state<HTMLDivElement | null>(null);
  /** A lint problem in the interface language (the converter's own messages stay as written). */
  const problemText = (p: { message: string; text?: Text }) => (p.text ? showText(p.text) : p.message);
  const dirty = $derived(text !== saved);
  const lines = $derived(text.split('\n'));
  const problemsByLine = $derived.by(() => {
    const map = new Map<number, Problem[]>();
    for (const p of draft?.problems ?? []) map.set(p.line, [...(map.get(p.line) ?? []), p]);
    return map;
  });

  const TOKEN_CLASS: Record<TokenKind, string> = {
    comment: 'text-subtle italic',
    directive: 'text-subtle',
    domain: 'text-brand',
    separator: 'text-warn font-semibold',
    selector: 'text-fg',
    scriptlet: 'text-ok',
    exception: 'text-ok font-semibold',
    pattern: 'text-fg',
    option: 'text-brand',
  };

  let lintTimer: ReturnType<typeof setTimeout> | null = null;
  let lintRun = 0;
  function scheduleLint() {
    if (lintTimer) clearTimeout(lintTimer);
    lintTimer = setTimeout(async () => {
      const run = ++lintRun;
      linting = true;
      try {
        const result = await lint(text);
        if (run === lintRun) draft = result;
      } catch (err) {
        if (run === lintRun) saveError = errorMessage(err);
      } finally {
        if (run === lintRun) linting = false;
      }
    }, 350);
  }

  function onInput() {
    saveError = null;
    report = null;
    scheduleLint();
  }

  async function save() {
    if (saving) return;
    saving = true;
    saveError = null;
    try {
      draft = await saveMine(text);
      saved = text;
    } catch (err) {
      saveError = errorMessage(err);
    } finally {
      saving = false;
    }
  }

  function revert() {
    text = saved;
    onInput();
  }

  function onKeydown(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && e.key === 's') {
      e.preventDefault();
      void save();
    }
  }

  /** Puts the caret at the start of a line and scrolls it into view. */
  async function goToLine(line: number) {
    if (!textarea || !scroller) return;
    const start = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
    textarea.focus();
    textarea.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0));
    await tick();
    scroller.scrollTop = Math.max(0, (line - 4) * LINE_HEIGHT);
  }
  const LINE_HEIGHT = 20;

  // ── Test on a page ────────────────────────────────────────────────────────
  let tabs = $state<LoggedTab[]>([]);
  let testTab = $state<number | null>(null);
  let testing = $state(false);
  let report = $state<TestReport | null>(null);
  let testError = $state<string | null>(null);

  async function loadTabs() {
    tabs = await loggedTabs();
    if (testTab === null || !tabs.some((tab) => tab.tabId === testTab)) testTab = tabs[0]?.tabId ?? null;
  }

  async function runTest() {
    testing = true;
    testError = null;
    try {
      await loadTabs();
      if (testTab === null) {
        testError = t('filters_open_page_first');
        return;
      }
      const data = draft && !linting ? draft : await lint(text);
      report = await testOnTab(testTab, data);
      if (!report) testError = t('filters_no_page');
    } catch (err) {
      testError = errorMessage(err);
    } finally {
      testing = false;
    }
  }

  // ── Subscriptions ─────────────────────────────────────────────────────────
  let address = $state('');
  let adding = $state(false);
  let addError = $state<string | null>(null);
  let updating = $state<string | null>(null);

  async function add(e: SubmitEvent) {
    e.preventDefault();
    if (!address.trim() || adding) return;
    adding = true;
    addError = null;
    try {
      await addSubscription(address);
      address = '';
    } catch (err) {
      addError = errorMessage(err);
    } finally {
      adding = false;
    }
  }

  async function update(id?: string) {
    updating = id ?? '*';
    try {
      await updateSubscriptions(id);
    } finally {
      updating = null;
    }
  }

  // ── Loading ───────────────────────────────────────────────────────────────
  async function loadSources() {
    const [s, policy] = await Promise.all([getUserFilters(), getPolicy()]);
    customAllowed = policy.allowCustomFilters;
    const ids = [MINE, ...s.subscriptions.map((sub) => sub.id)];
    const stored = await Promise.all(ids.map(readSource));
    settings = s;
    sources = Object.fromEntries(ids.map((id, i) => [id, stored[i]!]));
    status = await readRulesStatus();
  }

  onMount(() => {
    void (async () => {
      await loadSources();
      text = saved = settings?.text ?? '';
      draft = sources[MINE]?.data ?? null;
      loaded = true;
      if (text && !draft) scheduleLint();
      await loadTabs();
      if (await refreshIfStale()) await loadSources();
    })();
    const unwatch = kv.watch((changes) => {
      if (Object.keys(changes).some((k) => k === USER_FILTERS_KEY || k === USER_STATUS_KEY || isUserDataKey(k))) void loadSources();
    });
    // Tabs to test on: those with a request log, kept current as pages load.
    let pending: ReturnType<typeof setTimeout> | null = null;
    const stopLogs = watchLogs(() => {
      pending ??= setTimeout(() => {
        pending = null;
        void loadTabs();
      }, 500);
    });
    return () => {
      unwatch();
      stopLogs();
      if (pending) clearTimeout(pending);
    };
  });

  const mineCounts = $derived(sources[MINE]?.data ? compiledCounts(sources[MINE].data) : null);
  const draftCounts = $derived(draft ? compiledCounts(draft) : null);
  const errors = $derived((draft?.problems ?? []).filter((p) => p.level === 'error').length);
  const subName = (id: string) => settings?.subscriptions.find((s) => userRulesetId(s.id) === id)?.title ?? t('fix_subscribed_list');
  const sourceName = (rulesetId: string) => (rulesetId === userRulesetId(MINE) ? t('my_filters') : subName(rulesetId));
  const notices = $derived.by(() => {
    if (!status) return [] as string[];
    const out: string[] = [];
    if (status.skipped.length) {
      out.push(t('filters_over_budget', { sources: status.skipped.map(sourceName).join(', ') }));
    }
    for (const [id, reason] of Object.entries(status.rejected)) out.push(t('filters_rejected', { source: sourceName(id), reason }));
    if (status.unsupported.length) {
      out.push(tp('filters_unsupported', status.unsupported.length, { example: status.unsupported[0]!.filter }));
    }
    return out;
  });
</script>

<PageHeader title={t('my_filters')} subtitle={t('filters_subtitle')} />

{#if notices.length}
  <div class="mb-6 flex items-start gap-3 rounded-xl bg-warn-soft px-4 py-3 text-[13px] ring-1 ring-warn/30 ring-inset" id="filter-notices">
    <Icon name="info" size={17} class="mt-0.5 shrink-0 text-warn" />
    <div class="space-y-1">{#each notices as n (n)}<p>{n}</p>{/each}</div>
  </div>
{/if}

{#if !customAllowed}
  <div class="mb-6 flex items-start gap-3 rounded-xl bg-surface-2 px-4 py-3 text-[13px] ring-1 ring-line ring-inset" id="filters-managed">
    <Icon name="building" size={17} class="mt-0.5 shrink-0 text-muted" />
    <p>{t('managed_filters_off')}</p>
  </div>
{/if}

<section class="mb-7 overflow-hidden rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset" aria-label={t('my_filters')}>
  <div class="flex flex-wrap items-center gap-4 border-b border-line px-5 py-3.5">
    <Toggle label={t('filters_use')} checked={settings?.enabled ?? true} disabled={!customAllowed} onchange={(v) => setMineEnabled(v)} />
    <div class="min-w-0 flex-1">
      <div class="text-[14px] font-medium">{t('my_filters')}</div>
      <p class="text-[12px] text-subtle tabular-nums" id="mine-summary">
        {#if linting}
          {t('lists_checking')}
        {:else if draftCounts && draft?.filters}
          {t('filters_counts', { filters: tp('n_filters', draft.filters), network: tp('n_network_rules', draftCounts.network), hiding: tp('n_hiding_short', draftCounts.hiding), scriptlets: tp('n_scriptlets', draftCounts.scriptlets) })}
          {#if errors}<span class="text-off">· {tp('n_errors', errors)}</span>{/if}
        {:else}
          {t('filters_hint')}
        {/if}
      </p>
    </div>
    {#if saveError}<span class="text-[12.5px] text-off">{saveError}</span>{/if}
    {#if dirty}
      <span class="text-[12px] text-subtle">{t('filters_unsaved')}</span>
      <button type="button" onclick={revert} class="rounded-xl px-3 py-1.5 text-[13px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-fg">{t('filters_revert')}</button>
    {:else if mineCounts}
      <span class="flex items-center gap-1 text-[12px] text-ok"><Icon name="check" size={14} /> {t('filters_saved')}</span>
    {/if}
    <button
      type="button"
      onclick={save}
      disabled={!dirty || saving || !customAllowed}
      class="rounded-xl bg-brand px-3.5 py-1.5 text-[13px] font-medium text-on-brand transition-colors hover:bg-brand-strong disabled:cursor-not-allowed disabled:opacity-50"
      title={t('filters_save_hint')}
    >{saving ? t('filters_saving') : t('filters_save')}</button>
  </div>

  <div bind:this={scroller} class="relative max-h-[460px] min-h-[220px] overflow-auto bg-surface-2/50 font-mono text-[13px]">
    <!-- At least as tall as the scroller, so the textarea (and its placeholder) fills the empty editor. -->
    <div class="flex min-h-[220px] min-w-full w-max" style:line-height="{LINE_HEIGHT}px">
      <div class="sticky left-0 z-10 shrink-0 bg-surface-2 py-3 pr-3 pl-4 text-right text-subtle select-none tabular-nums" aria-hidden="true">
        {#each lines as _, i (i)}
          {@const p = problemsByLine.get(i + 1)}
          <div class={[p?.some((x) => x.level === 'error') ? 'text-off' : p ? 'text-warn' : '']}>{i + 1}</div>
        {/each}
      </div>
      <div class="relative min-w-[600px] flex-1">
        <pre class="pointer-events-none m-0 py-3 pr-6 pl-3 whitespace-pre" aria-hidden="true">{#each lines as line, i (i)}{@const p = problemsByLine.get(i + 1)}<div class={['min-h-[20px]', p?.some((x) => x.level === 'error') ? 'bg-off-soft' : p ? 'bg-warn-soft' : '']} title={p?.map(problemText).join('\n')}>{#each highlightLine(line) as tok, j (j)}<span class={TOKEN_CLASS[tok.kind]}>{tok.text}</span>{/each}{line ? '' : ' '}</div>{/each}</pre>
        <textarea
          bind:this={textarea}
          bind:value={text}
          oninput={onInput}
          onkeydown={onKeydown}
          spellcheck="false"
          autocomplete="off"
          wrap="off"
          readonly={!loaded || !customAllowed}
          aria-label={t('my_filters')}
          placeholder={t('filters_placeholder')}
          class="absolute inset-0 m-0 resize-none overflow-hidden bg-transparent py-3 pr-6 pl-3 whitespace-pre text-transparent caret-fg outline-none placeholder:text-subtle"
        ></textarea>
      </div>
    </div>
  </div>

  {#if draft?.problems.length}
    <ul class="max-h-40 divide-y divide-line overflow-auto border-t border-line text-[12.5px]" aria-label={t('filters_problems')} id="problems">
      {#each draft.problems as p, i (i)}
        <li>
          <button type="button" onclick={() => goToLine(p.line)} class="flex w-full items-baseline gap-3 px-5 py-1.5 text-left hover:bg-surface-2">
            <span class={['w-14 shrink-0 font-medium tabular-nums', p.level === 'error' ? 'text-off' : 'text-warn']}>{t('filters_line', { n: p.line })}</span>
            <span class="min-w-0 flex-1">{problemText(p)}</span>
            <code class="max-w-[40%] truncate text-[11.5px] text-subtle">{p.filter}</code>
          </button>
        </li>
      {/each}
      {#if draft.problemCount > draft.problems.length}
        <li class="px-5 py-1.5 text-subtle">…{tp('and_more', draft.problemCount - draft.problems.length)}</li>
      {/if}
    </ul>
  {/if}

  <div class="flex flex-wrap items-center gap-3 border-t border-line px-5 py-3.5" aria-label={t('filters_test_title')}>
    <Icon name="crosshair" size={16} class="text-muted" />
    <span class="text-[13px] font-medium">{t('filters_test_title')}</span>
    <select
      bind:value={testTab}
      onfocus={loadTabs}
      aria-label={t('filters_test_tab')}
      class="max-w-80 min-w-0 flex-1 truncate rounded-lg bg-surface px-2.5 py-1.5 text-[13px] ring-1 ring-line ring-inset outline-none focus:shadow-ring"
    >
      {#each tabs as tab (tab.tabId)}<option value={tab.tabId}>{tab.title}</option>{:else}<option value={null}>{t('filters_open_page')}</option>{/each}
    </select>
    <button
      type="button"
      onclick={runTest}
      disabled={testing}
      class="rounded-xl bg-surface-2 px-3.5 py-1.5 text-[13px] font-medium ring-1 ring-line ring-inset transition-colors hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-50"
    >{testing ? t('filters_testing') : t('filters_test')}</button>
    <span class="text-[12px] text-subtle">{t('filters_test_text')}</span>
  </div>
  {#if testError}
    <p class="border-t border-line px-5 py-3 text-[13px] text-off">{testError}</p>
  {:else if report}
    <div class="border-t border-line px-5 py-3" id="test-report">
      <p class="text-[12.5px] text-muted">
        {#if report.hits.length}
          {tp('filters_hits', report.hits.length)}
        {:else}
          {t('filters_no_hits')}
        {/if}
        <span class="text-subtle">{tp('filters_checked', report.requests)}</span>
      </p>
      {#if report.hits.length}
        <ul class="mt-2 space-y-1 text-[12.5px]">
          {#each report.hits as h (h.kind + h.filter)}
            <li class="flex items-baseline gap-3">
              <span class="w-24 shrink-0 text-subtle">{h.kind === 'network' ? tp('n_requests', h.count) : h.kind === 'hiding' ? tp('n_elements', h.count) : t('filters_runs')}</span>
              <code class="min-w-0 flex-1 truncate">{h.filter}</code>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  {/if}
</section>

<section class="mb-7" aria-label={t('filters_subscriptions')}>
  <div class="mb-3 flex items-end justify-between gap-4">
    <div>
      <h2 class="text-[12px] font-semibold tracking-wide text-muted uppercase">{t('filters_subscribed')}</h2>
      <p class="mt-1 text-[13px] text-muted">{t('filters_subscribed_text')}</p>
    </div>
    {#if settings?.subscriptions.length}
      <button
        type="button"
        onclick={() => update()}
        disabled={updating !== null}
        class="shrink-0 rounded-xl bg-surface-2 px-3.5 py-1.5 text-[13px] font-medium ring-1 ring-line ring-inset transition-colors hover:bg-surface-3 disabled:opacity-50"
      >{updating === '*' ? t('filters_updating') : t('filters_update_all')}</button>
    {/if}
  </div>
  <div class="divide-y divide-line overflow-hidden rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
    {#each settings?.subscriptions ?? [] as sub (sub.id)}
      {@const stored = sources[sub.id]}
      {@const counts = stored?.data ? compiledCounts(stored.data) : null}
      {@const title = sub.managed ? (stored?.data?.title ?? sub.title) : sub.title}
      <div class="flex items-center gap-4 px-5 py-4">
        <div class="min-w-0 flex-1">
          <div class="truncate text-[14px] font-medium">{title}</div>
          <p class="truncate text-[12px] text-subtle">{sub.url}</p>
          {#if sub.managed}<ManagedNote class="mt-0.5" />{/if}
          <p class="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-[12px] text-subtle tabular-nums">
            {#if stored?.data && counts}
              <span>{t('filters_counts', { filters: tp('n_filters', stored.data.filters), network: tp('n_network_rules', counts.network), hiding: tp('n_hiding_short', counts.hiding), scriptlets: tp('n_scriptlets', counts.scriptlets) })}</span>
              {#if stored.data.problemCount}<span title={stored.data.problems.slice(0, 5).map((p) => `${p.filter}: ${problemText(p)}`).join('\n')}>{tp('filters_not_applied', stored.data.problemCount)}</span>{/if}
            {/if}
            {#if stored?.fetchedAt}<span>{t('filters_updated', { when: ago(stored.fetchedAt) })}</span>{/if}
          </p>
          {#if stored?.error}<p class="mt-1 text-[12.5px] text-off">{t('filters_update_failed', { error: stored.errorText ? showText(stored.errorText) : stored.error })}</p>{/if}
        </div>
        <button
          type="button"
          onclick={() => update(sub.id)}
          disabled={updating !== null}
          class="text-subtle transition-colors hover:text-fg disabled:opacity-50"
          title={t('filters_update_now')}
          aria-label={t('filters_update_name', { name: sub.title })}
        ><Icon name="refresh" size={16} class={updating === sub.id ? 'animate-spin' : ''} /></button>
        {#if !sub.managed}
          <button type="button" onclick={() => removeSubscription(sub.id)} class="text-subtle transition-colors hover:text-off" title={t('filters_remove')} aria-label={t('filters_remove_name', { name: sub.title })}>
            <Icon name="x" size={16} />
          </button>
        {/if}
        <Toggle label={t('lists_enable', { name: title })} checked={sub.enabled} disabled={sub.managed} onchange={(v) => setSubscriptionEnabled(sub.id, v)} />
      </div>
    {/each}
    {#if customAllowed}
      <form class="flex items-center gap-3 px-5 py-4" onsubmit={add}>
        <input
          bind:value={address}
          type="url"
          placeholder="https://example.com/filters.txt"
          aria-label={t('filters_address')}
          class="min-w-0 flex-1 rounded-xl bg-surface-2 px-3 py-2 text-[13.5px] ring-1 ring-line ring-inset outline-none placeholder:text-subtle focus:shadow-ring"
        />
        <button
          type="submit"
          disabled={!address.trim() || adding}
          class="rounded-xl bg-brand px-3.5 py-2 text-[13px] font-medium text-on-brand transition-colors hover:bg-brand-strong disabled:cursor-not-allowed disabled:opacity-50"
        >{adding ? t('filters_adding') : t('filters_subscribe')}</button>
      </form>
    {/if}
    {#if addError}<p class="px-5 pb-4 text-[12.5px] text-off" id="add-error">{addError}</p>{/if}
  </div>
</section>

<details class="mb-7 rounded-2xl bg-surface px-5 py-4 text-[13px] shadow-card ring-1 ring-line ring-inset">
  <summary class="cursor-pointer font-medium">{t('filters_syntax')}</summary>
  <dl class="mt-3 grid grid-cols-1 gap-x-6 gap-y-0.5 font-mono text-[12.5px] break-all sm:grid-cols-[minmax(0,16rem)_1fr] sm:gap-y-2">
    <dt>||ads.example.com^</dt><dd class="font-sans text-muted">{t('filters_syntax_block')}</dd>
    <dt>||example.com/ad/*$script</dt><dd class="font-sans text-muted">{t('filters_syntax_path')}</dd>
    <dt>@@||example.org^$document</dt><dd class="font-sans text-muted">{t('filters_syntax_allow')}</dd>
    <dt>example.com##.promo</dt><dd class="font-sans text-muted">{t('filters_syntax_hide')}</dd>
    <dt>example.com##.card:has-text(Sponsored)</dt><dd class="font-sans text-muted">{t('filters_syntax_procedural')}</dd>
    <dt>example.com#@#.promo</dt><dd class="font-sans text-muted">{t('filters_syntax_unhide')}</dd>
    <dt>example.com##+js(set-constant, ads, false)</dt><dd class="font-sans text-muted">{t('filters_syntax_scriptlet')}</dd>
  </dl>
  <p class="mt-3 text-[12.5px] text-muted">
    {t('filters_footer')}
  </p>
</details>
