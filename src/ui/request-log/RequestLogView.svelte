<script lang="ts">
  /**
   * The request log: a tab's requests with the filter behind each block, and
   * what Velum hides and runs on the page. Shown by the dashboard (with a tab
   * picker) and by the DevTools panel (fixed to the inspected tab).
   */
  import { onMount } from 'svelte';
  import Icon from '@/src/ui/components/Icon.svelte';
  import Segmented from '@/src/ui/components/Segmented.svelte';
  import {
    describeList,
    loadSourceNames,
    describeRule,
    loggedTabs,
    readLog,
    watchLogs,
    type LoggedTab,
    type RuleInfo,
  } from '@/src/engine/request-log-client';
  import { summarize, type LogEntry, type RuleRef, type TabLog } from '@/src/engine/request-log-core';
  import { readPageActivity } from '@/src/engine/page-activity';
  import type { HidingHit, HidingKind, PageActivity } from '@/src/engine/page-activity-core';

  let {
    tabId: initialTab = null,
    inspected = false,
    onreload,
  }: {
    /** Tab to show first (dashboard) or the only tab shown (`inspected`). */
    tabId?: number | null;
    /** DevTools panel: show only `tabId`, without the tab picker. */
    inspected?: boolean;
    /** DevTools panel: reloads the inspected page, offered while it has no log yet. */
    onreload?: () => void;
  } = $props();

  type View = 'requests' | 'page';
  const VIEWS: { id: View; label: string }[] = [
    { id: 'requests', label: 'Requests' },
    { id: 'page', label: 'On this page' },
  ];

  type Show = 'all' | 'blocked' | 'allowed';
  const SHOW: { id: Show; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'blocked', label: 'Blocked' },
    { id: 'allowed', label: 'Allowed' },
  ];

  let tabs = $state<LoggedTab[]>([]);
  let selected = $state<number | null>(null);
  let log = $state<TabLog | null>(null);
  let show = $state<Show>('all');
  let query = $state('');
  let open = $state<string | null>(null);
  let rules = $state<Record<string, RuleInfo>>({});
  let loaded = $state(false);
  let view = $state<View>('requests');
  let activity = $state<PageActivity | null>(null);
  let scanning = $state(false);
  let scanned = $state(false);

  /** Hiding rules and scriptlets on the page; computed on request, never stored. */
  async function loadActivity() {
    const tab = selected;
    if (tab === null) return;
    scanning = true;
    try {
      const result = await readPageActivity(tab);
      if (selected === tab) activity = result;
    } finally {
      scanning = false;
      scanned = true;
    }
  }

  const ruleKey = (r: RuleRef) => `${r.rulesetId}:${r.ruleId}:${r.domain ?? ''}`;

  async function loadTabs() {
    const all = await loggedTabs();
    tabs = inspected ? all.filter((t) => t.tabId === initialTab) : all;
    if (selected === null || !tabs.some((t) => t.tabId === selected)) {
      const wanted = initialTab !== null && tabs.some((t) => t.tabId === initialTab) ? initialTab : null;
      selected = wanted ?? tabs.find((t) => t.active)?.tabId ?? tabs[0]?.tabId ?? null;
    }
  }

  async function loadLog() {
    log = selected === null ? null : await readLog(selected);
    loaded = true;
    // Resolve rule details for entries that have a rule.
    const missing = new Map<string, RuleRef>();
    for (const e of log?.entries ?? []) if (e.rule && !rules[ruleKey(e.rule)]) missing.set(ruleKey(e.rule), e.rule);
    if (!missing.size) return;
    const resolved = await Promise.all([...missing].map(async ([k, r]) => [k, await describeRule(r)] as const));
    rules = { ...rules, ...Object.fromEntries(resolved) };
  }

  onMount(() => {
    // Subscriptions are named in the log; their names come from storage.
    void loadSourceNames().then(loadTabs).then(loadLog);
    let pending: ReturnType<typeof setTimeout> | null = null;
    const stop = watchLogs((ids) => {
      if (pending) return;
      pending = setTimeout(() => {
        pending = null;
        // The first log of a tab may have just appeared: pick it before reading.
        void loadTabs().then(() => {
          if (selected === null || !ids.includes(selected)) return;
          return loadLog().then(() => {
            // The tab moved to another page: what was found no longer applies.
            if (view === 'page' && activity && log && log.pageUrl !== activity.pageUrl && !scanning) void loadActivity();
          });
        });
      }, 250);
    });
    return () => {
      stop();
      if (pending) clearTimeout(pending);
    };
  });

  function pick(id: number) {
    selected = id;
    open = null;
    activity = null;
    void loadLog();
    if (view === 'page') void loadActivity();
  }

  const KIND: Record<HidingKind, { label: string; hint: string }> = {
    user: { label: 'Yours', hint: 'Hidden by you with “Hide element”' },
    specific: { label: 'Site', hint: 'Site-specific element hiding' },
    procedural: { label: 'Procedural', hint: 'Site-specific procedural filter (matched by text, style or structure)' },
    generic: { label: 'Generic', hint: 'Generic element hiding, for every site' },
  };
  const hitList = (h: { rulesetId?: string }) =>
    h.rulesetId ? describeList(h.rulesetId) : { list: 'Your hidden elements', category: 'velum' as const };
  const matchesQuery = (text: string) => {
    const q = query.trim().toLowerCase();
    return !q || text.toLowerCase().includes(q);
  };
  const hiding = $derived(
    (activity?.hiding ?? []).filter((h) => matchesQuery(`${h.filter} ${KIND[h.kind].label} ${hitList(h).list} ${h.hosts.join(' ')}`)),
  );
  const scriptletHits = $derived(
    (activity?.scriptlets ?? []).filter((c) => matchesQuery(`${c.filter} ${hitList(c).list} ${c.hosts.join(' ')}`)),
  );
  const topFrame = $derived(activity?.frames.find((f) => f.frameId === 0) ?? null);
  const otherHosts = (h: { hosts: string[] }) => h.hosts.filter((x) => x !== topFrame?.host);
  const hiddenElements = $derived((activity?.hiding ?? []).reduce((n, h: HidingHit) => n + h.count, 0));

  const entries = $derived.by(() => {
    const q = query.trim().toLowerCase();
    return (log?.entries ?? []).filter((e) => {
      if (show === 'blocked' && e.outcome !== 'blocked' && e.outcome !== 'redirected') return false;
      if (show === 'allowed' && e.outcome !== 'allowed') return false;
      if (!q) return true;
      const info = e.rule ? rules[ruleKey(e.rule)] : undefined;
      return `${e.url} ${e.type} ${info?.filter ?? ''} ${info?.list ?? ''}`.toLowerCase().includes(q);
    });
  });
  const summary = $derived(summarize(log?.entries ?? []));
  const current = $derived(tabs.find((t) => t.tabId === selected) ?? null);

  const split = (url: string) => {
    try {
      const u = new URL(url);
      return { host: u.host, rest: `${u.pathname}${u.search}` };
    } catch {
      return { host: '', rest: url };
    }
  };
  const elapsed = (e: LogEntry) => `+${((e.t - (log?.startedAt ?? e.t)) / 1000).toFixed(2)} s`;

  const TYPE_LABELS: Record<string, string> = {
    main_frame: 'document',
    sub_frame: 'frame',
    xmlhttprequest: 'xhr',
    stylesheet: 'css',
    csp_report: 'csp',
  };
  const typeLabel = (t: string) => TYPE_LABELS[t] ?? t;

  const OUTCOME = {
    blocked: { label: 'Blocked', dot: 'bg-off', text: 'text-off' },
    redirected: { label: 'Replaced', dot: 'bg-warn', text: 'text-warn' },
    allowed: { label: 'Allowed', dot: 'bg-ok', text: 'text-muted' },
    pending: { label: 'Loading', dot: 'bg-surface-3', text: 'text-subtle' },
    failed: { label: 'Failed', dot: 'bg-line-strong', text: 'text-subtle' },
  } as const;

  const CATEGORY_DOT: Record<RuleInfo['category'], string> = {
    ads: 'bg-cat-ads',
    trackers: 'bg-cat-trackers',
    annoyances: 'bg-cat-annoyances',
    security: 'bg-off',
    velum: 'bg-brand',
    other: 'bg-subtle',
  };

  let copied = $state<string | null>(null);
  async function copy(text: string, id: string) {
    await navigator.clipboard.writeText(text);
    copied = id;
    setTimeout(() => (copied = copied === id ? null : copied), 1200);
  }
</script>

{#if loaded && !tabs.length}
  <div class="rounded-2xl bg-surface px-6 py-16 text-center shadow-card ring-1 ring-line ring-inset">
    <div class="mx-auto grid size-12 place-items-center rounded-2xl bg-surface-2 text-muted"><Icon name="activity" size={22} /></div>
    <h2 class="mt-4 text-[15px] font-semibold">Nothing logged yet</h2>
    <p class="mx-auto mt-1 max-w-sm text-[13.5px] text-muted">
      {inspected
        ? 'Reload the page and its requests will appear here as they happen.'
        : 'Open or reload a web page and its requests will appear here as they happen.'}
    </p>
    {#if onreload}
      <button
        type="button"
        onclick={onreload}
        class="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-brand px-3.5 py-2 text-[13px] font-medium text-on-brand transition-colors hover:bg-brand-strong"
      >
        <Icon name="refresh" size={14} />Reload page
      </button>
    {/if}
  </div>
{:else if loaded}
  <div class="grid gap-4">
    <!-- Tab picker and summary -->
    <section class="rounded-2xl bg-surface p-4 shadow-card ring-1 ring-line ring-inset">
      <div class="flex flex-wrap items-center gap-3">
        <div class="grid size-9 shrink-0 place-items-center overflow-hidden rounded-xl bg-surface-2 ring-1 ring-line">
          {#if current?.favIconUrl}
            <img src={current.favIconUrl} alt="" class="size-4.5" />
          {:else}
            <Icon name="globe" size={17} class="text-muted" />
          {/if}
        </div>
        {#if inspected}
          <div class="min-w-0 flex-1">
            <span class="block truncate text-[14px] font-semibold" title={current?.title}>{current?.title}</span>
            {#if log}<span class="block truncate text-[12px] text-muted" title={log.pageUrl}>{log.pageUrl}</span>{/if}
          </div>
        {:else}
        <label class="min-w-0 flex-1">
          <span class="sr-only">Tab</span>
          <select
            class="w-full truncate rounded-lg bg-transparent py-1 text-[14px] font-semibold outline-none"
            value={selected}
            onchange={(e) => pick(Number((e.currentTarget as HTMLSelectElement).value))}
            aria-label="Tab"
          >
            {#each tabs as t (t.tabId)}
              <option value={t.tabId}>{t.title}</option>
            {/each}
          </select>
          {#if log}<span class="block truncate text-[12px] text-muted" title={log.pageUrl}>{log.pageUrl}</span>{/if}
        </label>
        {/if}
        <dl class="flex gap-5 text-[12px]">
          {#each [
            { label: 'Requests', value: summary.total + (log?.dropped ?? 0), cls: '' },
            { label: 'Blocked', value: summary.blocked, cls: 'text-off' },
            { label: 'Replaced', value: summary.redirected, cls: 'text-warn' },
            { label: 'Exceptions', value: summary.excepted, cls: 'text-ok' },
          ] as s (s.label)}
            <div>
              <dt class="text-muted">{s.label}</dt>
              <dd class={['text-[18px] leading-tight font-semibold tabular-nums', s.cls]}>{s.value.toLocaleString()}</dd>
            </div>
          {/each}
        </dl>
      </div>
    </section>

    <!-- Filters -->
    <div class="flex flex-wrap items-center gap-3">
      <div class="w-64">
        <Segmented label="View" options={VIEWS} bind:value={view} onchange={(v) => v === 'page' && !activity && void loadActivity()} />
      </div>
      {#if view === 'requests'}
        <div class="w-64"><Segmented label="Show" options={SHOW} bind:value={show} /></div>
      {:else}
        <button
          type="button"
          onclick={loadActivity}
          disabled={scanning}
          class="flex items-center gap-1.5 rounded-xl bg-surface px-3 py-2 text-[13px] font-medium ring-1 ring-line ring-inset transition-colors hover:ring-line-strong disabled:opacity-60"
        >
          <Icon name="refresh" size={14} class={scanning ? 'animate-spin' : ''} />{scanning ? 'Scanning…' : 'Scan again'}
        </button>
      {/if}
      <label class="relative min-w-56 flex-1">
        <span class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-subtle"><Icon name="search" size={15} /></span>
        <input
          type="search"
          bind:value={query}
          placeholder={view === 'requests' ? 'Filter by URL, type, filter or list' : 'Filter by rule, list or host'}
          class="w-full rounded-xl bg-surface py-2 pr-3 pl-9 text-[13px] ring-1 ring-line ring-inset placeholder:text-subtle focus:ring-brand/50"
        />
      </label>
    </div>

    {#if view === 'requests'}
    <!-- Timeline -->
    <section class="overflow-hidden rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset" aria-label="Requests">
      <div class="grid grid-cols-[76px_96px_76px_minmax(0,1fr)_minmax(0,200px)] border-b border-line bg-surface-2 px-4 py-2.5 text-[12px] font-medium text-muted">
        <span>Time</span><span>Result</span><span>Type</span><span>URL</span><span>Rule</span>
      </div>
      {#if log && log.dropped > 0}
        <div class="border-b border-line px-4 py-2 text-[12px] text-subtle">
          {log.dropped.toLocaleString()} earlier requests are not shown.
        </div>
      {/if}
      {#each entries as e (e.id)}
        {@const o = OUTCOME[e.outcome]}
        {@const u = split(e.url)}
        {@const info = e.rule ? rules[ruleKey(e.rule)] : undefined}
        <div class="border-b border-line last:border-b-0" data-outcome={e.outcome}>
          <button
            type="button"
            onclick={() => (open = open === e.id ? null : e.id)}
            aria-expanded={open === e.id}
            class={[
              'grid w-full grid-cols-[76px_96px_76px_minmax(0,1fr)_minmax(0,200px)] items-center px-4 py-2 text-left text-[12.5px] transition-colors hover:bg-surface-2',
              open === e.id && 'bg-surface-2',
            ]}
          >
            <span class="font-mono text-[11.5px] text-subtle tabular-nums">{elapsed(e)}</span>
            <span class={['flex items-center gap-1.5 font-medium', o.text]}>
              <span class={['size-1.5 shrink-0 rounded-full', o.dot]}></span>{o.label}
            </span>
            <span class="text-muted">{typeLabel(e.type)}</span>
            <span class="truncate" title={e.url}>
              <span class="font-medium">{u.host}</span><span class="text-muted">{u.rest}</span>
            </span>
            <span class="flex min-w-0 items-center gap-1.5 pl-3 text-muted">
              {#if info}
                <span class={['size-2 shrink-0 rounded-sm', CATEGORY_DOT[info.category]]}></span>
                <span class="truncate">{info.list}</span>
              {:else if e.rule}
                <span class="truncate text-subtle">{e.rule.rulesetId}</span>
              {/if}
            </span>
          </button>

          {#if open === e.id}
            <div class="grid gap-3 bg-surface-2 px-4 pt-1 pb-4 pl-[88px] text-[12.5px]">
              {#if e.rule}
                <div class="rounded-xl bg-surface p-3 ring-1 ring-line ring-inset">
                  <div class="mb-1.5 flex items-center justify-between gap-3">
                    <span class="text-[11px] font-semibold tracking-wide text-muted uppercase">
                      {e.outcome === 'allowed' ? 'Exception' : 'Filter'}
                    </span>
                    {#if info?.filter}
                      <button
                        type="button"
                        onclick={() => copy(info.filter!, e.id)}
                        class="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] text-muted transition-colors hover:bg-surface-2 hover:text-fg"
                      >
                        <Icon name={copied === e.id ? 'check' : 'code'} size={13} />{copied === e.id ? 'Copied' : 'Copy'}
                      </button>
                    {/if}
                  </div>
                  {#if info?.filter}
                    <code class="block font-mono text-[12px] break-all text-fg">{info.filter}</code>
                  {:else}
                    <span class="text-muted">{info?.list ?? e.rule.rulesetId}</span>
                  {/if}
                  <div class="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-muted">
                    {#if info}
                      <span class="flex items-center gap-1.5">
                        <span class={['size-2 rounded-sm', CATEGORY_DOT[info.category]]}></span>{info.list}
                      </span>
                    {/if}
                    <span class="font-mono">{e.rule.rulesetId} #{e.rule.ruleId}</span>
                    {#if e.rule.approximate}
                      <span class="flex items-center gap-1 text-warn" title="Paired with the browser's match report by time; the rule could not be confirmed against this URL.">
                        <Icon name="info" size={13} />Best match
                      </span>
                    {/if}
                  </div>
                </div>
              {/if}
              <dl class="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-1">
                <dt class="text-muted">URL</dt>
                <dd class="font-mono text-[12px] break-all">{e.url}</dd>
                <dt class="text-muted">Requested by</dt>
                <dd>{e.initiator ?? '—'}{e.frameId > 0 ? ' (in a frame)' : ''}</dd>
                <dt class="text-muted">Method · type</dt>
                <dd>{e.method} · {typeLabel(e.type)}</dd>
              </dl>
            </div>
          {/if}
        </div>
      {:else}
        <div class="px-4 py-10 text-center text-[13px] text-muted">No requests match.</div>
      {/each}
    </section>
    {:else}
    <!-- On this page: element hiding and scriptlets -->
    {#if !activity}
      <div class="rounded-2xl bg-surface px-6 py-12 text-center text-[13px] text-muted shadow-card ring-1 ring-line ring-inset">
        {scanning || !scanned ? 'Scanning the page…' : 'This tab does not show a web page Velum can look into.'}
      </div>
    {:else}
      <p class="px-1 text-[12.5px] text-muted" aria-live="polite">
        {activity.hiding.length.toLocaleString()} hiding {activity.hiding.length === 1 ? 'rule matches' : 'rules match'}
        {hiddenElements.toLocaleString()} {hiddenElements === 1 ? 'element' : 'elements'}, and
        {activity.scriptlets.length.toLocaleString()} {activity.scriptlets.length === 1 ? 'scriptlet runs' : 'scriptlets run'}
        · {activity.checked.toLocaleString()} rules checked in {activity.frames.length}
        {activity.frames.length === 1 ? 'frame' : 'frames'}{activity.framesSkipped ? ` (${activity.framesSkipped} more not scanned)` : ''}
        at {new Date(activity.at).toLocaleTimeString()}. Nothing is kept once you leave this page.
      </p>
      {#if topFrame && (!topFrame.cosmetics || !topFrame.scriptlets)}
        <div class="flex items-start gap-2 rounded-xl bg-surface-2 px-3.5 py-2.5 text-[12.5px] text-muted ring-1 ring-line ring-inset">
          <Icon name="info" size={15} class="mt-px shrink-0" />
          <span>
            {#if !topFrame.cosmetics && !topFrame.scriptlets}
              Velum does not change this page: it is paused here, the site uses the Relaxed level, or element hiding and
              scriptlets are switched off for it.
            {:else if !topFrame.cosmetics}
              Element hiding from filter lists is off on this site.
            {:else}
              Scriptlets are off on this site.
            {/if}
          </span>
        </div>
      {/if}

      <section class="overflow-hidden rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset" aria-label="Hidden elements">
        <div class="grid grid-cols-[96px_minmax(0,1fr)_minmax(0,200px)_72px] border-b border-line bg-surface-2 px-4 py-2.5 text-[12px] font-medium text-muted">
          <span>Hiding</span><span>Rule</span><span>List</span><span class="text-right">Elements</span>
        </div>
        {#each hiding as h (`${h.kind}:${h.rulesetId ?? ''}:${h.filter}`)}
          {@const info = hitList(h)}
          {@const elsewhere = otherHosts(h)}
          <div class="group grid grid-cols-[96px_minmax(0,1fr)_minmax(0,200px)_72px] items-center border-b border-line px-4 py-2 text-[12.5px] last:border-b-0" data-kind={h.kind}>
            <span class="font-medium text-muted" title={KIND[h.kind].hint}>{KIND[h.kind].label}</span>
            <span class="flex min-w-0 items-center gap-1.5">
              <code class="truncate font-mono text-[12px]" title={h.filter}>{h.filter}</code>
              {#if elsewhere.length}
                <span class="shrink-0 truncate text-[11.5px] text-subtle" title={elsewhere.join(', ')}>in {elsewhere[0]}{elsewhere.length > 1 ? ` +${elsewhere.length - 1}` : ''}</span>
              {/if}
              <button
                type="button"
                onclick={() => copy(h.filter, h.filter)}
                class="ml-auto shrink-0 rounded-md p-0.5 text-subtle opacity-0 transition-opacity group-hover:opacity-100 hover:text-fg focus-visible:opacity-100"
                aria-label={`Copy ${h.filter}`}
                title="Copy"
              ><Icon name={copied === h.filter ? 'check' : 'code'} size={13} /></button>
            </span>
            <span class="flex min-w-0 items-center gap-1.5 pl-3 text-muted">
              <span class={['size-2 shrink-0 rounded-sm', CATEGORY_DOT[info.category]]}></span>
              <span class="truncate">{info.list}</span>
            </span>
            <span class="text-right font-medium tabular-nums">{h.count.toLocaleString()}</span>
          </div>
        {:else}
          <div class="px-4 py-8 text-center text-[13px] text-muted">
            {activity.hiding.length ? 'No hiding rules match.' : 'No hiding rule matches anything on this page right now.'}
          </div>
        {/each}
      </section>

      <section class="overflow-hidden rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset" aria-label="Scriptlets">
        <div class="grid grid-cols-[minmax(0,1fr)_minmax(0,200px)_minmax(0,160px)] border-b border-line bg-surface-2 px-4 py-2.5 text-[12px] font-medium text-muted">
          <span>Scriptlet</span><span>List</span><span>Runs in</span>
        </div>
        {#each scriptletHits as c (`${c.rulesetId}:${c.filter}`)}
          {@const info = hitList(c)}
          <div class="grid grid-cols-[minmax(0,1fr)_minmax(0,200px)_minmax(0,160px)] items-center border-b border-line px-4 py-2 text-[12.5px] last:border-b-0">
            <span class="min-w-0 truncate font-mono text-[12px]" title={c.filter}>
              <span class="font-medium">{c.name}</span><span class="text-muted">({c.args.join(', ')})</span>
            </span>
            <span class="flex min-w-0 items-center gap-1.5 pl-3 text-muted">
              <span class={['size-2 shrink-0 rounded-sm', CATEGORY_DOT[info.category]]}></span>
              <span class="truncate">{info.list}</span>
            </span>
            <span class="truncate pl-3 text-muted" title={c.hosts.join(', ')}>
              {c.hosts.length === 1 && c.hosts[0] === topFrame?.host ? 'This page' : c.hosts.join(', ')}
            </span>
          </div>
        {:else}
          <div class="px-4 py-8 text-center text-[13px] text-muted">
            {activity.scriptlets.length ? 'No scriptlets match.' : 'No scriptlets run on this page.'}
          </div>
        {/each}
      </section>
    {/if}
    {/if}
  </div>
{/if}
