<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from '@/src/ui/components/Icon.svelte';
  import PageHeader from './PageHeader.svelte';
  import { CATALOG, rulesetIdFor } from '@/src/lists/catalog';
  import { getEnabledLists } from '@/src/lists/state';
  import { browser } from 'wxt/browser';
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

  const KIND_TEXT = {
    missed: { title: 'Report a missed ad', lead: 'Ask the list’s maintainers to hide what you hid on this page, for everyone who uses the list.' },
    breakage: { title: 'Report a broken site', lead: 'Tell the list’s maintainers which of their filters breaks this page, so they can fix it for everyone.' },
    dangerous: { title: 'Report a site listed by mistake', lead: 'Ask the list’s maintainers to check this site and take it off their list if it is safe.' },
  } as const;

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
  <PageHeader title="Report to list maintainers" />
  <p class="text-[14px] text-muted">
    Start a report from the element zapper after hiding something, from “Fix this site” once it has found the cause, or
    from a dangerous-site warning.
  </p>
{:else}
  <PageHeader title={KIND_TEXT[request.kind].title} subtitle={KIND_TEXT[request.kind].lead} />

  <div class="grid gap-5">
    <div class="flex gap-3 rounded-2xl bg-brand-soft/60 p-4 text-[13px] ring-1 ring-brand/20 ring-inset">
      <Icon name="shield" size={17} class="mt-px shrink-0 text-brand" />
      <p>
        <span class="font-medium">Velum sends nothing.</span>
        <span class="text-muted">
          It opens the list’s public issue tracker with this report filled in. The page address and the text below reach the
          tracker when it opens; the issue is filed only if you submit it there, under your own account.
        </span>
      </p>
    </div>

    {#if !lists.length}
      <section class="rounded-2xl bg-surface p-6 shadow-card ring-1 ring-line ring-inset">
        <p class="text-[14px] text-muted">
          None of the lists involved has a public issue tracker. Fixes for your own filters and subscriptions belong in My
          filters or with the subscription’s author.
        </p>
      </section>
    {:else}
      <section class="grid gap-4 rounded-2xl bg-surface p-6 shadow-card ring-1 ring-line ring-inset">
        <label class="grid gap-1.5">
          <span class="text-[13px] font-medium">Filter list</span>
          <select bind:value={listId} class={[field, 'max-w-md']}>
            {#each lists as id (id)}
              <option value={id}>{reportableList(id)?.name}{request.lists.includes(id) ? ' (suggested)' : ''}</option>
            {/each}
          </select>
          {#if list}<span class="text-[12.5px] text-subtle">{list.description}</span>{/if}
          {#if request.kind === 'breakage' && request.part !== 'requests'}
            <span class="text-[12.5px] text-subtle">
              Velum can’t tell which list’s {request.part === 'scriptlets' ? 'scriptlets' : 'hiding rules'} break the page.
              {#if request.tab !== undefined}<a class="text-brand hover:underline" href="#/logger?tab={request.tab}">“On this page” in the request log</a> shows which lists act on it.{/if}
            </span>
          {/if}
        </label>

        <label class="grid gap-1.5">
          <span class="text-[13px] font-medium">Page address</span>
          <input bind:value={page} class={[field, 'font-mono text-[13px]']} spellcheck="false" aria-invalid={!pageOk} />
          <span class="text-[12.5px] {pageOk ? 'text-subtle' : 'text-off'}">
            {pageOk ? 'Velum left out anything after “?” or “#”. Shorten the path too if it holds anything private.' : 'Enter an http or https address.'}
          </span>
        </label>

        <label class="grid gap-1.5">
          <span class="text-[13px] font-medium">What happens</span>
          <textarea bind:value={details} rows="3" class={[field, 'resize-y leading-relaxed']}></textarea>
          <span class="text-[12.5px] text-subtle">Say what you see and, for a broken page, what you tried to do.</span>
        </label>

        {#if filters.length}
          <div class="grid gap-1.5">
            <span class="text-[13px] font-medium">{request.kind === 'missed' ? 'Suggested filters' : 'Filters involved'}</span>
            <pre class="overflow-x-auto rounded-xl bg-surface-2 px-3 py-2 font-mono text-[12.5px] ring-1 ring-line ring-inset">{filters.join('\n')}</pre>
          </div>
        {/if}
      </section>

      <section class="rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
        <div class="border-b border-line px-6 py-3.5">
          <h2 class="text-[14px] font-semibold">Preview</h2>
          <p class="mt-0.5 text-[13px] text-muted">{title}</p>
        </div>
        <pre class="max-h-80 overflow-auto px-6 py-4 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap text-muted">{body}</pre>
        {#if list?.report.note || link?.pasteBody}
          <div class="flex gap-2.5 border-t border-line px-6 py-3.5 text-[12.5px] text-muted">
            <Icon name="info" size={15} class="mt-px shrink-0 text-warn" />
            <p>
              {#if link?.pasteBody}The tracker’s form doesn’t take the text from Velum: it is copied when you open the form, so
                paste it there.{/if}
              {list?.report.note ?? ''}
            </p>
          </div>
        {/if}
        <div class="flex flex-wrap items-center gap-2 border-t border-line px-6 py-4">
          <button type="button" class={primary} onclick={open} disabled={!link}>
            <Icon name="external" size={15} />Open on {link?.site ?? 'the tracker'}
          </button>
          <button type="button" class={secondary} onclick={copy} disabled={!body}>
            <Icon name={copied ? 'check' : 'copy'} size={15} />{copied ? 'Copied' : 'Copy text'}
          </button>
        </div>
      </section>
    {/if}
  </div>
{/if}
