<script lang="ts">
  /**
   * The request log: a tab's requests with the filter behind each block, and
   * what Velum hides and runs on the page, cookie banners included. Shown by the dashboard (with a tab
   * picker) and by the DevTools panel (fixed to the inspected tab).
   */
  import { onMount } from 'svelte';
  import Icon from '@/src/ui/components/Icon.svelte';
  import ManagedNote from '@/src/ui/components/ManagedNote.svelte';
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
  import { readPageActivity, readPageConsent } from '@/src/engine/page-activity';
  import { consentSource, shownConsent, type ConsentHit, type ConsentOutcome } from '@/src/engine/consent-log-core';
  import { levelOfRule } from '@/src/engine/levels-core';
  import { allowAtLevel } from '@/src/engine/levels-client';
  import { logRelay } from '@/src/engine/request-log-relay-core';
  import type { HidingHit, HidingKind, PageActivity } from '@/src/engine/page-activity-core';
  import { getPolicy } from '@/src/storage/managed';
  import { EMPTY_POLICY, siteLocked } from '@/src/storage/managed-core';
  import { setSiteAutoReject } from '@/src/storage/settings';
  import { fmt, locale, t, tp } from '@/src/i18n';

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
    { id: 'requests', label: t('log_view_requests') },
    { id: 'page', label: t('log_view_page') },
  ];

  type Show = 'all' | 'blocked' | 'allowed';
  const SHOW: { id: Show; label: string }[] = [
    { id: 'all', label: t('log_show_all') },
    { id: 'blocked', label: t('log_blocked') },
    { id: 'allowed', label: t('log_allowed') },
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
  /** Level exceptions added from here: `<host>` → where (a site, or everywhere). */
  let levelAllowed = $state<Record<string, string>>({});
  /**
   * Blocks by the Strict or Lockdown level can be lifted from here. Not in
   * Firefox's DevTools panel, which reads through the background and writes nothing.
   */
  const levelBlock = (e: LogEntry) =>
    !logRelay() && e.outcome === 'blocked' && e.rule?.rulesetId === '_dynamic' && levelOfRule(e.rule.ruleId) !== null;
  const hostOf = (url: string | undefined) => {
    try {
      return url ? new URL(url).hostname : null;
    } catch {
      return null;
    }
  };
  async function allowLevel(e: LogEntry, everywhere: boolean) {
    const host = hostOf(e.url);
    const site = hostOf(log?.pageUrl);
    if (!host || (!everywhere && !site)) return;
    await allowAtLevel(everywhere ? null : site, host);
    levelAllowed = { ...levelAllowed, [host]: everywhere ? t('log_level_allowed_everywhere') : t('log_level_allowed_on', { site: site! }) };
  }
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

  /** Banners are answered while the view is open: re-read them without scanning the page again. */
  let consentReads = 0;
  async function refreshConsent() {
    const tab = selected;
    const pageUrl = activity?.pageUrl;
    if (tab === null || !pageUrl) return;
    const read = ++consentReads;
    const consent = await readPageConsent(tab);
    // Reads can overlap: only the latest one counts.
    if (consent && read === consentReads && selected === tab && activity?.pageUrl === pageUrl) activity = { ...activity, consent };
  }

  let policy = $state(EMPTY_POLICY);
  /** Site whose automatic rejection was switched off from here. */
  let rejectOff = $state<string | null>(null);
  async function setAutoReject(host: string, on: boolean) {
    await setSiteAutoReject(host, on);
    rejectOff = on ? null : host;
    await refreshConsent();
  }

  const ruleKey = (r: RuleRef) => `${r.rulesetId}:${r.ruleId}:${r.domain ?? ''}`;

  async function loadTabs() {
    const all = await loggedTabs();
    tabs = inspected ? all.filter((tab) => tab.tabId === initialTab) : all;
    if (selected === null || !tabs.some((tab) => tab.tabId === selected)) {
      const wanted = initialTab !== null && tabs.some((tab) => tab.tabId === initialTab) ? initialTab : null;
      selected = wanted ?? tabs.find((tab) => tab.active)?.tabId ?? tabs[0]?.tabId ?? null;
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
    void getPolicy().then((p) => (policy = p));
    let pending: ReturnType<typeof setTimeout> | null = null;
    const stop = watchLogs((ids) => {
      if (pending) return;
      pending = setTimeout(() => {
        pending = null;
        // The first log of a tab may have just appeared: pick it before reading.
        void loadTabs().then(() => {
          if (selected === null || (ids.length > 0 && !ids.includes(selected))) return;
          return loadLog().then(() => {
            // The tab moved to another page: what was found no longer applies.
            if (view !== 'page' || !activity || !log || scanning) return;
            void (log.pageUrl !== activity.pageUrl ? loadActivity() : refreshConsent());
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
    rejectOff = null;
    void loadLog();
    if (view === 'page') void loadActivity();
  }

  const KIND: Record<HidingKind, { label: string; hint: string }> = {
    user: { label: t('log_kind_user'), hint: t('log_kind_user_hint') },
    specific: { label: t('log_kind_specific'), hint: t('log_kind_specific_hint') },
    procedural: { label: t('log_kind_procedural'), hint: t('log_kind_procedural_hint') },
    generic: { label: t('log_kind_generic'), hint: t('log_kind_generic_hint') },
    html: { label: t('log_kind_html'), hint: t('log_kind_html_hint') },
    replace: { label: t('log_kind_replace'), hint: t('log_kind_replace_hint') },
  };
  const hitList = (h: { rulesetId?: string }) =>
    h.rulesetId ? describeList(h.rulesetId) : { list: t('log_your_hidden'), category: 'velum' as const };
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
  const consentHits = $derived(shownConsent(activity?.consent.hits ?? []));
  const topFrame = $derived(activity?.frames.find((f) => f.frameId === 0) ?? null);
  const otherHosts = (h: { hosts: string[] }) => h.hosts.filter((x) => x !== topFrame?.host);
  const hiddenElements = $derived((activity?.hiding ?? []).reduce((n, h: HidingHit) => n + (h.kind === 'replace' ? 0 : h.count), 0));

  const entries = $derived.by(() => {
    const q = query.trim().toLowerCase();
    return (log?.entries ?? []).filter((e) => {
      if (show === 'blocked' && e.outcome !== 'blocked' && e.outcome !== 'redirected') return false;
      if (show === 'allowed' && e.outcome !== 'allowed') return false;
      if (!q) return true;
      const info = e.rule ? rules[ruleKey(e.rule)] : undefined;
      return `${e.url} ${e.type} ${typeLabel(e)} ${info?.filter ?? ''} ${info?.list ?? ''}`.toLowerCase().includes(q);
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
  const elapsed = (e: LogEntry) =>
    `+${t('unit_seconds', { n: ((e.t - (log?.startedAt ?? e.t)) / 1000).toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }) })}`;

  const TYPE_LABELS: Record<string, string> = {
    main_frame: 'document',
    sub_frame: 'frame',
    xmlhttprequest: 'xhr',
    stylesheet: 'css',
    csp_report: 'csp',
  };
  const typeLabel = (e: LogEntry) => (e.rule?.popup !== undefined ? 'popup' : (TYPE_LABELS[e.type] ?? e.type));

  const OUTCOME = {
    blocked: { label: t('log_blocked'), dot: 'bg-off', text: 'text-off' },
    redirected: { label: t('log_replaced'), dot: 'bg-warn', text: 'text-warn' },
    allowed: { label: t('log_allowed'), dot: 'bg-ok', text: 'text-muted' },
    pending: { label: t('log_loading'), dot: 'bg-surface-3', text: 'text-subtle' },
    failed: { label: t('log_failed'), dot: 'bg-line-strong', text: 'text-subtle' },
  } as const;

  const CONSENT: Record<ConsentOutcome, { label: string; hint: string; dot: string; text: string }> = {
    present: { label: t('log_consent_present'), hint: t('log_consent_present_hint'), dot: 'bg-line-strong', text: 'text-subtle' },
    answering: { label: t('log_consent_answering'), hint: t('log_consent_answering_hint'), dot: 'bg-surface-3', text: 'text-subtle' },
    passed: { label: t('log_consent_passed'), hint: t('log_consent_passed_hint'), dot: 'bg-warn', text: 'text-warn' },
    rejected: { label: t('log_consent_rejected'), hint: t('log_consent_rejected_hint'), dot: 'bg-ok', text: 'text-ok' },
    hidden: { label: t('log_consent_hidden'), hint: t('log_consent_hidden_hint'), dot: 'bg-warn', text: 'text-warn' },
    failed: { label: t('log_consent_failed'), hint: t('log_consent_failed_hint'), dot: 'bg-off', text: 'text-off' },
  };
  const consentName = (h: ConsentHit) => {
    const source = consentSource(h.cmp);
    return source.kind === 'named' ? source.name : t(source.kind === 'site' ? 'log_consent_by_site' : 'log_consent_by_text');
  };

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
    <h2 class="mt-4 text-[15px] font-semibold">{t('log_empty_title')}</h2>
    <p class="mx-auto mt-1 max-w-sm text-[13.5px] text-muted">
      {inspected ? t('log_empty_inspected') : t('log_empty')}
    </p>
    {#if onreload}
      <button
        type="button"
        onclick={onreload}
        class="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-brand px-3.5 py-2 text-[13px] font-medium text-on-brand transition-colors hover:bg-brand-strong"
      >
        <Icon name="refresh" size={14} />{t('log_reload')}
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
          <div class="min-w-48 flex-1">
            <span class="block truncate text-[14px] font-semibold" title={current?.title}>{current?.title}</span>
            {#if log}<span class="block truncate text-[12px] text-muted" title={log.pageUrl}>{log.pageUrl}</span>{/if}
          </div>
        {:else}
        <label class="min-w-48 flex-1">
          <span class="sr-only">{t('log_tab')}</span>
          <select
            class="w-full truncate rounded-lg bg-transparent py-1 text-[14px] font-semibold outline-none"
            value={selected}
            onchange={(e) => pick(Number((e.currentTarget as HTMLSelectElement).value))}
            aria-label={t('log_tab')}
          >
            {#each tabs as tab (tab.tabId)}
              <option value={tab.tabId}>{tab.title}</option>
            {/each}
          </select>
          {#if log}<span class="block truncate text-[12px] text-muted" title={log.pageUrl}>{log.pageUrl}</span>{/if}
        </label>
        {/if}
        <dl class="flex flex-wrap gap-x-5 gap-y-2 text-[12px]">
          {#each [
            { label: t('log_view_requests'), value: summary.total + (log?.dropped ?? 0), cls: '' },
            { label: t('log_blocked'), value: summary.blocked, cls: 'text-off' },
            { label: t('log_replaced'), value: summary.redirected, cls: 'text-warn' },
            { label: t('log_exceptions'), value: summary.excepted, cls: 'text-ok' },
          ] as s (s.label)}
            <div>
              <dt class="text-muted">{s.label}</dt>
              <dd class={['text-[18px] leading-tight font-semibold tabular-nums', s.cls]}>{fmt(s.value)}</dd>
            </div>
          {/each}
        </dl>
      </div>
    </section>

    <!-- Filters -->
    <div class="flex flex-wrap items-center gap-3">
      <div class="w-full sm:w-64">
        <Segmented label={t('log_view')} options={VIEWS} bind:value={view} onchange={(v) => v === 'page' && !activity && void loadActivity()} />
      </div>
      {#if view === 'requests'}
        <div class="w-full sm:w-80"><Segmented label={t('log_show')} options={SHOW} bind:value={show} /></div>
      {:else}
        <button
          type="button"
          onclick={loadActivity}
          disabled={scanning}
          class="flex items-center gap-1.5 rounded-xl bg-surface px-3 py-2 text-[13px] font-medium ring-1 ring-line ring-inset transition-colors hover:ring-line-strong disabled:opacity-60"
        >
          <Icon name="refresh" size={14} class={scanning ? 'animate-spin' : ''} />{scanning ? t('log_scanning') : t('log_scan_again')}
        </button>
      {/if}
      <label class="relative min-w-56 flex-1">
        <span class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-subtle"><Icon name="search" size={15} /></span>
        <input
          type="search"
          bind:value={query}
          placeholder={view === 'requests' ? t('log_filter_requests') : t('log_filter_page')}
          class="w-full rounded-xl bg-surface py-2 pr-3 pl-9 text-[13px] ring-1 ring-line ring-inset placeholder:text-subtle focus:ring-brand/50"
        />
      </label>
    </div>

    {#if view === 'requests'}
    <!-- Timeline -->
    <section class="overflow-hidden rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset" aria-label={t('log_view_requests')}>
      <div class="grid grid-cols-[56px_98px_minmax(0,1fr)] sm:grid-cols-[76px_96px_76px_minmax(0,1fr)_minmax(0,200px)] border-b border-line bg-surface-2 px-4 py-2.5 text-[12px] font-medium text-muted">
        <span>{t('log_col_time')}</span><span>{t('log_col_result')}</span><span class="hidden sm:inline">{t('log_col_type')}</span><span>URL</span><span class="hidden sm:inline">{t('log_col_rule')}</span>
      </div>
      {#if log && log.dropped > 0}
        <div class="border-b border-line px-4 py-2 text-[12px] text-subtle">
          {tp('log_dropped', log.dropped)}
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
              'grid w-full grid-cols-[56px_98px_minmax(0,1fr)] sm:grid-cols-[76px_96px_76px_minmax(0,1fr)_minmax(0,200px)] items-center px-4 py-2 text-left text-[12.5px] transition-colors hover:bg-surface-2',
              open === e.id && 'bg-surface-2',
            ]}
          >
            <span class="font-mono text-[11.5px] text-subtle tabular-nums">{elapsed(e)}</span>
            <span class={['flex items-center gap-1.5 font-medium', o.text]}>
              <span class={['size-1.5 shrink-0 rounded-full', o.dot]}></span>{o.label}
            </span>
            <span class="hidden text-muted sm:inline">{typeLabel(e)}</span>
            <span class="truncate" title={e.url}>
              <span class="font-medium">{u.host}</span><span class="text-muted">{u.rest}</span>
            </span>
            <span class="hidden min-w-0 items-center gap-1.5 pl-3 text-muted sm:flex">
              {#if info}
                <span class={['size-2 shrink-0 rounded-sm', CATEGORY_DOT[info.category]]}></span>
                <span class="truncate">{info.list}</span>
              {:else if e.rule}
                <span class="truncate text-subtle">{e.rule.rulesetId}</span>
              {/if}
            </span>
          </button>

          {#if open === e.id}
            <div class="grid gap-3 bg-surface-2 px-4 pt-1 pb-4 sm:pl-[88px] text-[12.5px]">
              {#if e.rule}
                <div class="rounded-xl bg-surface p-3 ring-1 ring-line ring-inset">
                  <div class="mb-1.5 flex items-center justify-between gap-3">
                    <span class="text-[11px] font-semibold tracking-wide text-muted uppercase">
                      {e.outcome === 'allowed' ? t('log_exception') : t('log_filter')}
                    </span>
                    {#if info?.filter}
                      <button
                        type="button"
                        onclick={() => copy(info.filter!, e.id)}
                        class="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] text-muted transition-colors hover:bg-surface-2 hover:text-fg"
                      >
                        <Icon name={copied === e.id ? 'check' : 'code'} size={13} />{copied === e.id ? t('report_copied') : t('log_copy')}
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
                      <span class="flex items-center gap-1 text-warn" title={t('log_best_match_hint')}>
                        <Icon name="info" size={13} />{t('log_best_match')}
                      </span>
                    {/if}
                  </div>
                  {#if levelBlock(e)}
                    {@const host = hostOf(e.url)}
                    {@const site = hostOf(log?.pageUrl)}
                    <div class="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3 text-[12px]">
                      {#if host && levelAllowed[host]}
                        <span class="flex items-center gap-1.5 text-ok"><Icon name="check" size={13} />{levelAllowed[host]}</span>
                        <span class="text-muted">{t('log_level_reload')}</span>
                      {:else if host}
                        <span class="text-muted">{t('log_level_lift', { host })}</span>
                        {#if site}
                          <button
                            type="button"
                            onclick={() => allowLevel(e, false)}
                            class="rounded-lg bg-surface-2 px-2 py-1 font-medium ring-1 ring-line ring-inset transition-colors hover:bg-surface-3"
                          >{t('log_level_allow_on', { site })}</button>
                        {/if}
                        <button
                          type="button"
                          onclick={() => allowLevel(e, true)}
                          class="rounded-lg bg-surface-2 px-2 py-1 font-medium ring-1 ring-line ring-inset transition-colors hover:bg-surface-3"
                        >{t('log_level_allow_everywhere')}</button>
                      {/if}
                    </div>
                  {/if}
                </div>
              {/if}
              <dl class="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-1">
                <dt class="text-muted">URL</dt>
                <dd class="font-mono text-[12px] break-all">{e.url}</dd>
                {#if e.rule?.cname}
                  <dt class="text-muted">{t('log_cname')}</dt>
                  <dd class="font-mono text-[12px] break-all" title={t('log_cname_hint')}>{e.rule.cname}</dd>
                {/if}
                <dt class="text-muted">{t('log_requested_by')}</dt>
                <dd>{e.initiator ?? '—'}{e.frameId > 0 ? ` ${t('log_in_frame')}` : ''}</dd>
                <dt class="text-muted">{t('log_method_type')}</dt>
                <dd>{e.method} · {typeLabel(e)}</dd>
              </dl>
            </div>
          {/if}
        </div>
      {:else}
        <div class="px-4 py-10 text-center text-[13px] text-muted">{t('log_no_requests')}</div>
      {/each}
    </section>
    {:else}
    <!-- On this page: element hiding, cookie banners and scriptlets -->
    {#if !activity}
      <div class="rounded-2xl bg-surface px-6 py-12 text-center text-[13px] text-muted shadow-card ring-1 ring-line ring-inset">
        {scanning || !scanned ? t('log_scanning_page') : t('log_no_page')}
      </div>
    {:else}
      <p class="px-1 text-[12.5px] text-muted" aria-live="polite">
        {tp('log_hiding_summary', activity.hiding.length, { elements: tp('n_matched_elements', hiddenElements) })}
        {tp('log_scriptlets_run', activity.scriptlets.length)}
        · {tp('log_rules_checked', activity.checked, { frames: tp('n_frames', activity.frames.length) })}{activity.framesSkipped
          ? ` ${t('log_frames_skipped', { n: activity.framesSkipped })}`
          : ''}
        {t('log_at', { time: new Date(activity.at).toLocaleTimeString(locale()) })}
      </p>
      {#if topFrame && (!topFrame.cosmetics || !topFrame.scriptlets)}
        <div class="flex items-start gap-2 rounded-xl bg-surface-2 px-3.5 py-2.5 text-[12.5px] text-muted ring-1 ring-line ring-inset">
          <Icon name="info" size={15} class="mt-px shrink-0" />
          <span>
            {#if !topFrame.cosmetics && !topFrame.scriptlets && !activity.consent.on}
              {t('log_unchanged')}
            {:else if !topFrame.cosmetics && !topFrame.scriptlets}
              {t('log_hiding_off')} {t('log_scriptlets_off')}
            {:else if !topFrame.cosmetics}
              {t('log_hiding_off')}
            {:else}
              {t('log_scriptlets_off')}
            {/if}
          </span>
        </div>
      {/if}

      <section class="overflow-hidden rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset" aria-label={t('log_consent')}>
        <div class="border-b border-line bg-surface-2 px-4 py-2.5 text-[12px] font-medium text-muted">{t('log_consent')}</div>
        {#each consentHits as h (`${h.frameId}:${h.host}:${h.cmp}`)}
          {@const o = CONSENT[h.outcome]}
          <div class="grid gap-x-3 gap-y-0.5 border-b border-line px-4 py-2 text-[12.5px] last:border-b-0 sm:grid-cols-[minmax(0,200px)_minmax(0,1fr)]" data-consent={h.outcome}>
            <span class={['flex items-center gap-1.5 font-medium', o.text]}>
              <span class={['size-1.5 shrink-0 rounded-full', o.dot]}></span>{o.label}
            </span>
            <span class="min-w-0">
              <span class="font-medium" title={h.cmp}>{consentName(h)}</span>
              {#if h.host !== topFrame?.host}<span class="text-[11.5px] text-subtle">{t('log_in_host', { host: h.host })}</span>{/if}
              <span class="block text-muted">{o.hint}</span>
            </span>
          </div>
        {:else}
          {#if activity.consent.on}
            <div class="px-4 py-6 text-center text-[13px] text-muted">{t('log_consent_none')}</div>
          {/if}
        {/each}
        {#if topFrame && (!activity.consent.on || (consentHits.length > 0 && !logRelay()))}
          {@const site = topFrame.host}
          <div class="flex flex-wrap items-center gap-2 px-4 py-2.5 text-[12px] text-muted">
            {#if rejectOff === site}
              <span class="flex items-center gap-1.5 text-ok"><Icon name="check" size={13} />{t('log_consent_turned_off', { site })}</span>
              <span>{t('log_level_reload')}</span>
              <button
                type="button"
                onclick={() => setAutoReject(site, true)}
                class="rounded-lg bg-surface-2 px-2 py-1 font-medium text-fg ring-1 ring-line ring-inset transition-colors hover:bg-surface-3"
              >{t('log_consent_turn_on')}</button>
            {:else if !activity.consent.on}
              <span>{t('log_consent_off')}</span>
            {:else if siteLocked(policy, site, 'autoReject')}
              <ManagedNote />
            {:else}
              <span>{t('log_consent_trouble')}</span>
              <button
                type="button"
                onclick={() => setAutoReject(site, false)}
                class="rounded-lg bg-surface-2 px-2 py-1 font-medium text-fg ring-1 ring-line ring-inset transition-colors hover:bg-surface-3"
              >{t('log_consent_turn_off', { site })}</button>
            {/if}
          </div>
        {/if}
      </section>

      <section class="overflow-hidden rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset" aria-label={t('log_hidden_elements')}>
        <div class="grid grid-cols-[minmax(0,1fr)_56px] sm:grid-cols-[96px_minmax(0,1fr)_minmax(0,200px)_72px] border-b border-line bg-surface-2 px-4 py-2.5 text-[12px] font-medium text-muted">
          <span class="hidden sm:inline">{t('log_col_hiding')}</span><span>{t('log_col_rule')}</span><span class="hidden sm:inline">{t('log_col_list')}</span><span class="text-right">{t('log_col_elements')}</span>
        </div>
        {#each hiding as h (`${h.kind}:${h.rulesetId ?? ''}:${h.filter}`)}
          {@const info = hitList(h)}
          {@const elsewhere = otherHosts(h)}
          <div class="group grid grid-cols-[minmax(0,1fr)_56px] sm:grid-cols-[96px_minmax(0,1fr)_minmax(0,200px)_72px] items-center border-b border-line px-4 py-2 text-[12.5px] last:border-b-0" data-kind={h.kind}>
            <span class="hidden font-medium text-muted sm:inline" title={KIND[h.kind].hint}>{KIND[h.kind].label}</span>
            <span class="flex min-w-0 items-center gap-1.5">
              <code class="truncate font-mono text-[12px]" title={h.filter}>{h.filter}</code>
              {#if elsewhere.length}
                <span class="shrink-0 truncate text-[11.5px] text-subtle" title={elsewhere.join(', ')}>{t('log_in_host', { host: elsewhere[0]! })}{elsewhere.length > 1 ? ` +${elsewhere.length - 1}` : ''}</span>
              {/if}
              <button
                type="button"
                onclick={() => copy(h.filter, h.filter)}
                class="ml-auto shrink-0 rounded-md p-0.5 text-subtle opacity-0 transition-opacity group-hover:opacity-100 hover:text-fg focus-visible:opacity-100"
                aria-label={t('log_copy_filter', { filter: h.filter })}
                title={t('log_copy')}
              ><Icon name={copied === h.filter ? 'check' : 'code'} size={13} /></button>
            </span>
            <span class="hidden min-w-0 items-center gap-1.5 pl-3 text-muted sm:flex">
              <span class={['size-2 shrink-0 rounded-sm', CATEGORY_DOT[info.category]]}></span>
              <span class="truncate">{info.list}</span>
            </span>
            <span class="text-right font-medium tabular-nums">{fmt(h.count)}</span>
          </div>
        {:else}
          <div class="px-4 py-8 text-center text-[13px] text-muted">
            {activity.hiding.length ? t('log_no_hiding_match') : t('log_no_hiding')}
          </div>
        {/each}
      </section>

      <section class="overflow-hidden rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset" aria-label={t('log_scriptlets')}>
        <div class="grid grid-cols-[minmax(0,1fr)_minmax(0,120px)] sm:grid-cols-[minmax(0,1fr)_minmax(0,200px)_minmax(0,160px)] border-b border-line bg-surface-2 px-4 py-2.5 text-[12px] font-medium text-muted">
          <span>{t('log_col_scriptlet')}</span><span>{t('log_col_list')}</span><span class="hidden sm:inline">{t('log_col_runs_in')}</span>
        </div>
        {#each scriptletHits as c (`${c.rulesetId}:${c.filter}`)}
          {@const info = hitList(c)}
          <div class="grid grid-cols-[minmax(0,1fr)_minmax(0,120px)] sm:grid-cols-[minmax(0,1fr)_minmax(0,200px)_minmax(0,160px)] items-center border-b border-line px-4 py-2 text-[12.5px] last:border-b-0">
            <span class="min-w-0 truncate font-mono text-[12px]" title={c.filter}>
              <span class="font-medium">{c.name}</span><span class="text-muted">({c.args.join(', ')})</span>
            </span>
            <span class="flex min-w-0 items-center gap-1.5 pl-3 text-muted">
              <span class={['size-2 shrink-0 rounded-sm', CATEGORY_DOT[info.category]]}></span>
              <span class="truncate">{info.list}</span>
            </span>
            <span class="hidden truncate pl-3 text-muted sm:inline" title={c.hosts.join(', ')}>
              {c.hosts.length === 1 && c.hosts[0] === topFrame?.host ? t('log_this_page') : c.hosts.join(', ')}
            </span>
          </div>
        {:else}
          <div class="px-4 py-8 text-center text-[13px] text-muted">
            {activity.scriptlets.length ? t('log_no_scriptlets_match') : t('log_no_scriptlets')}
          </div>
        {/each}
      </section>
    {/if}
    {/if}
  </div>
{/if}
