<script lang="ts">
  import { onMount, tick } from 'svelte';
  import PageHeader from './PageHeader.svelte';
  import Icon from '@/src/ui/components/Icon.svelte';
  import Toggle from '@/src/ui/components/Toggle.svelte';
  import { ago, fmt, plural } from '@/src/ui/format';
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
        if (run === lintRun) saveError = (err as Error).message;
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
      saveError = (err as Error).message;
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
    if (testTab === null || !tabs.some((t) => t.tabId === testTab)) testTab = tabs[0]?.tabId ?? null;
  }

  async function runTest() {
    testing = true;
    testError = null;
    try {
      await loadTabs();
      if (testTab === null) {
        testError = 'Open a web page in another tab first.';
        return;
      }
      const data = draft && !linting ? draft : await lint(text);
      report = await testOnTab(testTab, data);
      if (!report) testError = 'This tab shows no web page.';
    } catch (err) {
      testError = (err as Error).message;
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
      addError = (err as Error).message;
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
    const s = await getUserFilters();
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
  const subName = (id: string) => settings?.subscriptions.find((s) => userRulesetId(s.id) === id)?.title ?? 'A subscribed list';
  const sourceName = (rulesetId: string) => (rulesetId === userRulesetId(MINE) ? 'My filters' : subName(rulesetId));
  const notices = $derived.by(() => {
    if (!status) return [] as string[];
    const out: string[] = [];
    if (status.skipped.length) {
      out.push(`Not enough rule budget for the network filters of ${status.skipped.map(sourceName).join(', ')}; their element hiding and scriptlets still apply.`);
    }
    for (const [id, reason] of Object.entries(status.rejected)) out.push(`The browser rejected the network filters of ${sourceName(id)} (${reason}).`);
    if (status.unsupported.length) {
      out.push(`${plural(status.unsupported.length, 'regular expression is', 'regular expressions are')} too complex for the browser and left out, such as ${status.unsupported[0]!.filter}.`);
    }
    return out;
  });
</script>

<PageHeader title="My filters" subtitle="Your own rules and the filter lists you subscribe to, in the syntax of uBlock Origin and AdGuard." />

{#if notices.length}
  <div class="mb-6 flex items-start gap-3 rounded-xl bg-warn-soft px-4 py-3 text-[13px] ring-1 ring-warn/30 ring-inset" id="filter-notices">
    <Icon name="info" size={17} class="mt-0.5 shrink-0 text-warn" />
    <div class="space-y-1">{#each notices as n (n)}<p>{n}</p>{/each}</div>
  </div>
{/if}

<section class="mb-7 overflow-hidden rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset" aria-label="My filters">
  <div class="flex items-center gap-4 border-b border-line px-5 py-3.5">
    <Toggle label="Use my filters" checked={settings?.enabled ?? true} onchange={(v) => setMineEnabled(v)} />
    <div class="min-w-0 flex-1">
      <div class="text-[14px] font-medium">My filters</div>
      <p class="text-[12px] text-subtle tabular-nums" id="mine-summary">
        {#if linting}
          Checking…
        {:else if draftCounts && draft?.filters}
          {plural(draft.filters, 'filter', 'filters')}: {plural(draftCounts.network, 'network rule', 'network rules')},
          {plural(draftCounts.hiding, 'hiding rule', 'hiding rules')}, {plural(draftCounts.scriptlets, 'scriptlet', 'scriptlets')}
          {#if errors}<span class="text-off">· {plural(errors, 'error', 'errors')}</span>{/if}
        {:else}
          One filter per line. Lines starting with ! are comments.
        {/if}
      </p>
    </div>
    {#if saveError}<span class="text-[12.5px] text-off">{saveError}</span>{/if}
    {#if dirty}
      <span class="text-[12px] text-subtle">Unsaved changes</span>
      <button type="button" onclick={revert} class="rounded-xl px-3 py-1.5 text-[13px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-fg">Revert</button>
    {:else if mineCounts}
      <span class="flex items-center gap-1 text-[12px] text-ok"><Icon name="check" size={14} /> Saved</span>
    {/if}
    <button
      type="button"
      onclick={save}
      disabled={!dirty || saving}
      class="rounded-xl bg-brand px-3.5 py-1.5 text-[13px] font-medium text-on-brand transition-colors hover:bg-brand-strong disabled:cursor-not-allowed disabled:opacity-50"
      title="Save (Ctrl+S)"
    >{saving ? 'Saving…' : 'Save'}</button>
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
        <pre class="pointer-events-none m-0 py-3 pr-6 pl-3 whitespace-pre" aria-hidden="true">{#each lines as line, i (i)}{@const p = problemsByLine.get(i + 1)}<div class={['min-h-[20px]', p?.some((x) => x.level === 'error') ? 'bg-off-soft' : p ? 'bg-warn-soft' : '']} title={p?.map((x) => x.message).join('\n')}>{#each highlightLine(line) as t, j (j)}<span class={TOKEN_CLASS[t.kind]}>{t.text}</span>{/each}{line ? '' : ' '}</div>{/each}</pre>
        <textarea
          bind:this={textarea}
          bind:value={text}
          oninput={onInput}
          onkeydown={onKeydown}
          spellcheck="false"
          autocomplete="off"
          wrap="off"
          readonly={!loaded}
          aria-label="My filters"
          placeholder={'! Block a request\n||ads.example.com^\n! Hide an element on one site\nexample.com##.promo-banner\n! Allow a site\n@@||example.org^$document'}
          class="absolute inset-0 m-0 resize-none overflow-hidden bg-transparent py-3 pr-6 pl-3 whitespace-pre text-transparent caret-fg outline-none placeholder:text-subtle"
        ></textarea>
      </div>
    </div>
  </div>

  {#if draft?.problems.length}
    <ul class="max-h-40 divide-y divide-line overflow-auto border-t border-line text-[12.5px]" aria-label="Problems" id="problems">
      {#each draft.problems as p, i (i)}
        <li>
          <button type="button" onclick={() => goToLine(p.line)} class="flex w-full items-baseline gap-3 px-5 py-1.5 text-left hover:bg-surface-2">
            <span class={['w-14 shrink-0 font-medium tabular-nums', p.level === 'error' ? 'text-off' : 'text-warn']}>Line {p.line}</span>
            <span class="min-w-0 flex-1">{p.message}</span>
            <code class="max-w-[40%] truncate text-[11.5px] text-subtle">{p.filter}</code>
          </button>
        </li>
      {/each}
      {#if draft.problemCount > draft.problems.length}
        <li class="px-5 py-1.5 text-subtle">…and {fmt(draft.problemCount - draft.problems.length)} more</li>
      {/if}
    </ul>
  {/if}

  <div class="flex flex-wrap items-center gap-3 border-t border-line px-5 py-3.5" aria-label="Test on a page">
    <Icon name="crosshair" size={16} class="text-muted" />
    <span class="text-[13px] font-medium">Test on a page</span>
    <select
      bind:value={testTab}
      onfocus={loadTabs}
      aria-label="Tab to test on"
      class="max-w-80 min-w-0 flex-1 truncate rounded-lg bg-surface px-2.5 py-1.5 text-[13px] ring-1 ring-line ring-inset outline-none focus:shadow-ring"
    >
      {#each tabs as t (t.tabId)}<option value={t.tabId}>{t.title}</option>{:else}<option value={null}>Open a web page in another tab</option>{/each}
    </select>
    <button
      type="button"
      onclick={runTest}
      disabled={testing}
      class="rounded-xl bg-surface-2 px-3.5 py-1.5 text-[13px] font-medium ring-1 ring-line ring-inset transition-colors hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-50"
    >{testing ? 'Testing…' : 'Test'}</button>
    <span class="text-[12px] text-subtle">Checks the filters as written, unsaved, against the tab's requests and elements. Nothing on the page changes.</span>
  </div>
  {#if testError}
    <p class="border-t border-line px-5 py-3 text-[13px] text-off">{testError}</p>
  {:else if report}
    <div class="border-t border-line px-5 py-3" id="test-report">
      <p class="text-[12.5px] text-muted">
        {#if report.hits.length}
          {plural(report.hits.length, 'filter matches', 'filters match')} on this page
        {:else}
          None of your filters match on this page
        {/if}
        <span class="text-subtle">({plural(report.requests, 'request', 'requests')} and the page's elements checked).</span>
      </p>
      {#if report.hits.length}
        <ul class="mt-2 space-y-1 text-[12.5px]">
          {#each report.hits as h (h.kind + h.filter)}
            <li class="flex items-baseline gap-3">
              <span class="w-24 shrink-0 text-subtle">{h.kind === 'network' ? plural(h.count, 'request', 'requests') : h.kind === 'hiding' ? plural(h.count, 'element', 'elements') : 'runs'}</span>
              <code class="min-w-0 flex-1 truncate">{h.filter}</code>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  {/if}
</section>

<section class="mb-7" aria-label="Subscriptions">
  <div class="mb-3 flex items-end justify-between gap-4">
    <div>
      <h2 class="text-[12px] font-semibold tracking-wide text-muted uppercase">Subscribed lists</h2>
      <p class="mt-1 text-[13px] text-muted">Filter lists from any address, downloaded once a day without cookies or identifiers.</p>
    </div>
    {#if settings?.subscriptions.length}
      <button
        type="button"
        onclick={() => update()}
        disabled={updating !== null}
        class="shrink-0 rounded-xl bg-surface-2 px-3.5 py-1.5 text-[13px] font-medium ring-1 ring-line ring-inset transition-colors hover:bg-surface-3 disabled:opacity-50"
      >{updating === '*' ? 'Updating…' : 'Update all'}</button>
    {/if}
  </div>
  <div class="divide-y divide-line overflow-hidden rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
    {#each settings?.subscriptions ?? [] as sub (sub.id)}
      {@const stored = sources[sub.id]}
      {@const counts = stored?.data ? compiledCounts(stored.data) : null}
      <div class="flex items-center gap-4 px-5 py-4">
        <div class="min-w-0 flex-1">
          <div class="truncate text-[14px] font-medium">{sub.title}</div>
          <p class="truncate text-[12px] text-subtle">{sub.url}</p>
          <p class="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-[12px] text-subtle tabular-nums">
            {#if stored?.data && counts}
              <span>{plural(stored.data.filters, 'filter', 'filters')}: {plural(counts.network, 'network rule', 'network rules')}, {plural(counts.hiding, 'hiding rule', 'hiding rules')}, {plural(counts.scriptlets, 'scriptlet', 'scriptlets')}</span>
              {#if stored.data.problemCount}<span title={stored.data.problems.slice(0, 5).map((p) => `${p.filter}: ${p.message}`).join('\n')}>{plural(stored.data.problemCount, 'filter', 'filters')} not applied</span>{/if}
            {/if}
            {#if stored?.fetchedAt}<span>Updated {ago(stored.fetchedAt)}</span>{/if}
          </p>
          {#if stored?.error}<p class="mt-1 text-[12.5px] text-off">Last update failed: {stored.error}</p>{/if}
        </div>
        <button
          type="button"
          onclick={() => update(sub.id)}
          disabled={updating !== null}
          class="text-subtle transition-colors hover:text-fg disabled:opacity-50"
          title="Update now"
          aria-label={`Update ${sub.title}`}
        ><Icon name="refresh" size={16} class={updating === sub.id ? 'animate-spin' : ''} /></button>
        <button type="button" onclick={() => removeSubscription(sub.id)} class="text-subtle transition-colors hover:text-off" title="Remove" aria-label={`Remove ${sub.title}`}>
          <Icon name="x" size={16} />
        </button>
        <Toggle label={`Enable ${sub.title}`} checked={sub.enabled} onchange={(v) => setSubscriptionEnabled(sub.id, v)} />
      </div>
    {/each}
    <form class="flex items-center gap-3 px-5 py-4" onsubmit={add}>
      <input
        bind:value={address}
        type="url"
        placeholder="https://example.com/filters.txt"
        aria-label="Address of a filter list"
        class="min-w-0 flex-1 rounded-xl bg-surface-2 px-3 py-2 text-[13.5px] ring-1 ring-line ring-inset outline-none placeholder:text-subtle focus:shadow-ring"
      />
      <button
        type="submit"
        disabled={!address.trim() || adding}
        class="rounded-xl bg-brand px-3.5 py-2 text-[13px] font-medium text-on-brand transition-colors hover:bg-brand-strong disabled:cursor-not-allowed disabled:opacity-50"
      >{adding ? 'Adding…' : 'Subscribe'}</button>
    </form>
    {#if addError}<p class="px-5 pb-4 text-[12.5px] text-off" id="add-error">{addError}</p>{/if}
  </div>
</section>

<details class="mb-7 rounded-2xl bg-surface px-5 py-4 text-[13px] shadow-card ring-1 ring-line ring-inset">
  <summary class="cursor-pointer font-medium">Filter syntax</summary>
  <dl class="mt-3 grid grid-cols-[minmax(0,16rem)_1fr] gap-x-6 gap-y-2 font-mono text-[12.5px]">
    <dt>||ads.example.com^</dt><dd class="font-sans text-muted">Block requests to a host and its subdomains</dd>
    <dt>||example.com/ad/*$script</dt><dd class="font-sans text-muted">Block scripts under a path; options follow $ (third-party, image, domain=…)</dd>
    <dt>@@||example.org^$document</dt><dd class="font-sans text-muted">Allow everything on a site</dd>
    <dt>example.com##.promo</dt><dd class="font-sans text-muted">Hide elements on one site (##.promo hides them everywhere)</dd>
    <dt>example.com##.card:has-text(Sponsored)</dt><dd class="font-sans text-muted">Hide by text, style or structure (procedural, needs a site)</dd>
    <dt>example.com#@#.promo</dt><dd class="font-sans text-muted">Stop hiding .promo on a site, whichever list hides it</dd>
    <dt>example.com##+js(set-constant, ads, false)</dt><dd class="font-sans text-muted">Run a scriptlet; AdGuard's #%#//scriptlet(…) works too</dd>
  </dl>
  <p class="mt-3 text-[12.5px] text-muted">
    Your filters follow the same rules as the lists: nothing on the page changes at the Relaxed level or on paused
    sites, and “Fix this site” can turn them off on a site.
  </p>
</details>
