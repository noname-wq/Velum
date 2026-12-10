<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from '@/src/ui/components/Icon.svelte';
  import PageHeader from './PageHeader.svelte';
  import { CATALOG, rulesetIdFor } from '@/src/lists/catalog';
  import { getEnabledLists } from '@/src/lists/state';
  import { browser } from 'wxt/browser';
  import { t, type MessageKey } from '@/src/i18n';
  import { listDescription, listName, trackerNote } from '@/src/lists/texts';

  const optionName = (id: string) => {
    const l = reportableList(id);
    return l ? listName(l) : '';
  };
  import Message from '@/src/ui/components/Message.svelte';
  import { extensionVersion, isExtension } from '@/src/platform/ext';
  import { fixKey, type FixState } from '@/src/engine/fix-core';
  import type { RuleRef } from '@/src/engine/request-log-core';
  import { describeRule, readLog } from '@/src/engine/request-log-client';
  import {
    browserLabel,
    defaultDetails,
    hidingFilters,
    pageAddress,
    reportableList,
    reportBody,
    reportTitle,
    trackerLink,
    type ReportRequest,
  } from '@/src/engine/report-core';

  let { request }: { request: ReportRequest | null } = $props();

  // The page is in the interface language; the report itself stays in English for the maintainers.
  const KIND_TEXT: Record<ReportRequest['kind'], { title: MessageKey; lead: MessageKey }> = {
    missed: { title: 'report_missed_title', lead: 'report_missed_lead' },
    breakage: { title: 'report_breakage_title', lead: 'report_breakage_lead' },
    dangerous: { title: 'report_dangerous_title', lead: 'report_dangerous_lead' },
  };

  /** Suggested lists first, then the other enabled ones that take reports (not for dangerous sites). */
  let lists = $state<string[]>([]);
  let listId = $state('');
  // svelte-ignore state_referenced_locally
  let page = $state(request ? (pageAddress(request.page) ?? '') : '');
  // svelte-ignore state_referenced_locally
  let details = $state(request ? defaultDetails(request) : '');
  let blockedBy = $state<Record<string, string[]>>({});
  let copied = $state(false);

  onMount(() => {
    if (!request) return;
    const req = request;
    void (async () => {
      const suggested = req.lists.filter((id) => reportableList(id));
      let others: string[] = [];
      if (req.kind !== 'dangerous' && !(req.kind === 'breakage' && req.part === 'requests' && suggested.length)) {
        const enabled = new Set(await getEnabledLists());
        others = CATALOG.filter((l) => l.report && enabled.has(l.id) && l.category !== 'security')
          .map(rulesetIdFor)
          .filter((id) => !suggested.includes(id));
      }
      const all = [...suggested, ...others];
      listId = all[0] ?? '';
      lists = all;
      if (req.kind === 'breakage' && req.host && req.tab !== undefined) blockedBy = await filtersThatBlocked(req.tab, req.host);
    })();
  });

  /**
   * Filters, per ruleset, that blocked or replaced requests to `host` in the tab:
   * the rules “Fix this site” kept for the host (the log no longer shows them once
   * the host is allowed for a test), else the tab's request log.
   */
  async function filtersThatBlocked(tab: number, host: string): Promise<Record<string, string[]>> {
    const fix = isExtension ? ((await browser.storage.session.get(fixKey(tab)))[fixKey(tab)] as FixState | undefined) : undefined;
    const suspect = fix?.suspects.find((s) => s.kind === 'requests' && s.host === host);
    let rules: RuleRef[] = suspect?.kind === 'requests' ? (suspect.rules ?? []) : [];
    if (!rules.length) {
      rules = ((await readLog(tab))?.entries ?? []).flatMap((e) => {
        if (!e.rule || (e.outcome !== 'blocked' && e.outcome !== 'redirected')) return [];
        try {
          return new URL(e.url).hostname === host ? [e.rule] : [];
        } catch {
          return [];
        }
      });
    }
    const out: Record<string, Set<string>> = {};
    for (const rule of rules) {
      const { filter } = await describeRule(rule);
      if (filter) (out[rule.rulesetId] ??= new Set()).add(filter);
    }
    return Object.fromEntries(Object.entries(out).map(([id, set]) => [id, [...set]]));
  }

  const list = $derived(reportableList(listId));
  const filters = $derived.by(() => {
    if (!request) return [];
    if (request.kind === 'missed') return hidingFilters(page || request.page, request.selectors ?? []);
    return blockedBy[listId] ?? [];
  });
  const pageOk = $derived(pageAddress(page) !== null);
  const title = $derived(request ? reportTitle({ kind: request.kind, page }) : '');
  const body = $derived(
    request && list
      ? reportBody({
          kind: request.kind,
          page,
          list: list.name,
          details,
          filters,
          browser: browserLabel(navigator.userAgent),
          version: extensionVersion(),
          ...(request.part ? { part: request.part } : {}),
          ...(request.host ? { host: request.host } : {}),
        })
      : '',
  );
  const link = $derived(list && pageOk ? trackerLink(list.report, { title, body, page }) : null);

  async function copy() {
    await navigator.clipboard.writeText(body);
    copied = true;
    setTimeout(() => (copied = false), 2000);
  }
  async function open() {
    if (!link) return;
    if (link.pasteBody) await copy().catch(() => {});
    window.open(link.url, '_blank', 'noopener,noreferrer');
  }

  const field =
    'min-w-0 rounded-xl bg-surface-2 px-3 py-2 text-[13.5px] ring-1 ring-line ring-inset outline-none placeholder:text-subtle focus:shadow-ring';
  const primary =
    'flex items-center gap-1.5 rounded-xl bg-brand px-3.5 py-2 text-[13px] font-medium text-on-brand transition-colors hover:bg-brand-strong disabled:cursor-not-allowed disabled:opacity-50';
  const secondary =
    'flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13px] font-medium text-muted ring-1 ring-line transition-colors ring-inset hover:bg-surface-2 hover:text-fg disabled:cursor-not-allowed disabled:opacity-50';
</script>

{#if !request}
  <PageHeader title={t('report_page_title')} />
  <p class="text-[14px] text-muted">{t('report_how_to_start')}</p>
{:else}
  <PageHeader title={t(KIND_TEXT[request.kind].title)} subtitle={t(KIND_TEXT[request.kind].lead)} />

  <div class="grid gap-5">
    <div class="flex gap-3 rounded-2xl bg-brand-soft/60 p-4 text-[13px] ring-1 ring-brand/20 ring-inset">
      <Icon name="shield" size={17} class="mt-px shrink-0 text-brand" />
      <p>
        <span class="font-medium">{t('report_sends_nothing')}</span>
        <span class="text-muted">{t('report_sends_nothing_text')}</span>
      </p>
    </div>

    {#if !lists.length}
      <section class="rounded-2xl bg-surface p-6 shadow-card ring-1 ring-line ring-inset">
        <p class="text-[14px] text-muted">{t('report_no_tracker')}</p>
      </section>
    {:else}
      <section class="grid gap-4 rounded-2xl bg-surface p-6 shadow-card ring-1 ring-line ring-inset">
        <label class="grid gap-1.5">
          <span class="text-[13px] font-medium">{t('report_list')}</span>
          <select bind:value={listId} class={[field, 'max-w-md']}>
            {#each lists as id (id)}
              <option value={id}>{optionName(id)}{request.lists.includes(id) ? ` ${t('report_suggested')}` : ''}</option>
            {/each}
          </select>
          {#if list}<span class="text-[12.5px] text-subtle">{listDescription(list)}</span>{/if}
          {#if request.kind === 'breakage' && request.part !== 'requests'}
            <span class="text-[12.5px] text-subtle">
              {t(request.part === 'scriptlets' ? 'report_unknown_scriptlets' : 'report_unknown_hiding')}
              {#if request.tab !== undefined}<Message key="report_see_log" slots={{ link: logLink }} />{/if}
              {#snippet logLink()}<a class="text-brand hover:underline" href="#/logger?tab={request.tab}">{t('report_log_link')}</a>{/snippet}
            </span>
          {/if}
        </label>

        <label class="grid gap-1.5">
          <span class="text-[13px] font-medium">{t('report_page')}</span>
          <input bind:value={page} class={[field, 'font-mono text-[13px]']} spellcheck="false" aria-invalid={!pageOk} />
          <span class="text-[12.5px] {pageOk ? 'text-subtle' : 'text-off'}">
            {pageOk ? t('report_page_ok') : t('report_page_bad')}
          </span>
        </label>

        <label class="grid gap-1.5">
          <span class="text-[13px] font-medium">{t('report_details')}</span>
          <textarea bind:value={details} rows="3" class={[field, 'resize-y leading-relaxed']}></textarea>
          <span class="text-[12.5px] text-subtle">{t('report_details_hint')}</span>
        </label>

        {#if filters.length}
          <div class="grid gap-1.5">
            <span class="text-[13px] font-medium">{request.kind === 'missed' ? t('report_suggested_filters') : t('report_filters_involved')}</span>
            <pre class="overflow-x-auto rounded-xl bg-surface-2 px-3 py-2 font-mono text-[12.5px] ring-1 ring-line ring-inset">{filters.join('\n')}</pre>
          </div>
        {/if}
      </section>

      <section class="rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
        <div class="border-b border-line px-6 py-3.5">
          <h2 class="text-[14px] font-semibold">{t('report_preview')}</h2>
          <p class="mt-0.5 text-[13px] text-muted">{title}</p>
        </div>
        <pre class="max-h-80 overflow-auto px-6 py-4 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap text-muted">{body}</pre>
        {#if trackerNote(list?.report) || link?.pasteBody}
          <div class="flex gap-2.5 border-t border-line px-6 py-3.5 text-[12.5px] text-muted">
            <Icon name="info" size={15} class="mt-px shrink-0 text-warn" />
            <p>
              {#if link?.pasteBody}{t('report_paste')}{/if}
              {trackerNote(list?.report) ?? ''}
            </p>
          </div>
        {/if}
        <div class="flex flex-wrap items-center gap-2 border-t border-line px-6 py-4">
          <button type="button" class={primary} onclick={open} disabled={!link}>
            <Icon name="external" size={15} />{link?.site ? t('report_open_on', { site: link.site }) : t('report_open_tracker')}
          </button>
          <button type="button" class={secondary} onclick={copy} disabled={!body}>
            <Icon name={copied ? 'check' : 'copy'} size={15} />{copied ? t('report_copied') : t('report_copy')}
          </button>
        </div>
      </section>
    {/if}
  </div>
{/if}
