<script lang="ts">
  import Icon from '@/src/ui/components/Icon.svelte';
  import { CATALOG, rulesetIdFor } from '@/src/lists/catalog';
  import { isTesting, LEVEL_SOURCES, testsLeft, type FixState, type Suspect } from '@/src/engine/fix-core';
  import { sendFix } from '@/src/engine/fix-client';
  import type { FixMessage } from '@/src/engine/fix';
  import { reportableList, reportRoute } from '@/src/engine/report-core';
  import { openDashboard } from '@/src/platform/ext';

  let {
    tabId,
    hostname,
    pageUrl,
    fix = $bindable(),
    onclose,
    onpause,
  }: {
    tabId: number;
    hostname: string;
    /** The tab's address, for a report to the list's maintainers. */
    pageUrl: string | null;
    fix: FixState | null;
    onclose: () => void;
    onpause: () => void;
  } = $props();

  let busy = $state(false);
  let error = $state<string | null>(null);

  async function send(msg: FixMessage) {
    busy = true;
    error = null;
    try {
      fix = await sendFix(msg);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      busy = false;
    }
  }

  const start = () => send({ type: 'fix:start', tabId });
  const reply = (works: boolean) => send({ type: 'fix:answer', tabId, works });
  async function keep() {
    await send({ type: 'fix:keep', tabId });
    if (!error) onclose();
  }
  async function finish() {
    await send({ type: 'fix:cancel', tabId });
    if (!error) onclose();
  }

  // The user's own filters are `user-mine` (“My filters”) and `user-<id>` (subscriptions).
  const listName = (rulesetId: string) =>
    LEVEL_SOURCES[rulesetId] ??
    CATALOG.find((l) => rulesetIdFor(l) === rulesetId)?.name ??
    (rulesetId === 'user-mine' ? 'My filters' : rulesetId.startsWith('user-') ? 'a list you subscribed to' : rulesetId);

  const SWITCH_TEXT = {
    cosmetics: { title: 'Element hiding', detail: 'Hidden ads and annoyances on the page' },
    scriptlets: { title: 'Scriptlets', detail: 'Small scripts that defuse ads and trackers' },
    autoReject: { title: 'Cookie auto-reject', detail: 'Automatic “reject all” on cookie banners' },
  } as const;

  function title(s: Suspect): string {
    return s.kind === 'requests' ? s.host : SWITCH_TEXT[s.kind].title;
  }
  function detail(s: Suspect): string {
    if (s.kind === 'requests') {
      const lists = s.rulesets.map(listName).join(', ');
      return `${s.count} ${s.count === 1 ? 'request' : 'requests'} blocked${lists ? ` by ${lists}` : ''}`;
    }
    return SWITCH_TEXT[s.kind].detail;
  }

  const offNow = $derived.by(() => {
    if (!fix || fix.phase === 'baseline') return [];
    return fix.testing.map((i) => fix!.suspects[i]!);
  });
  const suspectCount = $derived(fix?.suspects.length ?? 0);
  const culprit = $derived(fix?.phase === 'found' && fix.culprit !== undefined ? fix.suspects[fix.culprit] : undefined);
  /**
   * Lists to report the culprit to: those that blocked the host, or none known
   * for element hiding and scriptlets (the report page then offers the enabled
   * lists). Cookie auto-reject is not a list, so it has nobody to report to.
   */
  const reportLists = $derived.by((): string[] | null => {
    if (!culprit || !pageUrl) return null;
    if (culprit.kind === 'requests') {
      const lists = culprit.rulesets.filter((id) => reportableList(id));
      return lists.length ? lists : null;
    }
    return culprit.kind === 'autoReject' ? null : [];
  });
  function report() {
    if (!culprit || !pageUrl || !reportLists) return;
    openDashboard(
      reportRoute({
        kind: 'breakage',
        page: pageUrl,
        lists: reportLists,
        part: culprit.kind,
        ...(culprit.kind === 'requests' ? { host: culprit.host } : {}),
        tab: tabId,
      }),
    );
  }
</script>

<section class="rounded-2xl bg-surface p-4 shadow-card ring-1 ring-line ring-inset" aria-live="polite">
  <div class="mb-3 flex items-center gap-2">
    <span class="grid size-8 place-items-center rounded-lg bg-brand-soft text-brand"><Icon name="wrench" size={16} /></span>
    <div class="min-w-0 flex-1">
      <h1 class="text-[14px] font-semibold">Fix this site</h1>
      <p class="truncate text-[12px] text-muted">{hostname}</p>
    </div>
    {#if !fix || !isTesting(fix)}
      <button
        type="button"
        onclick={fix ? finish : onclose}
        class="grid size-8 place-items-center rounded-lg text-subtle transition-colors hover:bg-surface-2 hover:text-fg"
        aria-label="Close"
      >
        <Icon name="x" size={16} />
      </button>
    {/if}
  </div>

  {#if !fix}
    <p class="text-[12.5px] leading-relaxed text-muted">
      Something not working? Velum will reload the page a few times with parts of its protection switched off.
      After each reload, try the page again and tell Velum whether it works.
    </p>
    <ul class="mt-3 grid gap-1.5 text-[12px] text-muted">
      <li class="flex gap-2"><Icon name="check" size={14} class="mt-px shrink-0 text-ok" />Only this tab is affected while testing.</li>
      <li class="flex gap-2"><Icon name="check" size={14} class="mt-px shrink-0 text-ok" />Nothing changes unless you confirm the fix.</li>
    </ul>
    <button
      type="button"
      onclick={start}
      disabled={busy}
      class="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-brand py-2 text-[13px] font-medium text-on-brand transition-colors hover:bg-brand-strong disabled:opacity-60"
    >
      <Icon name="refresh" size={15} class={busy ? 'animate-spin' : ''} />{busy ? 'Reloading…' : 'Start'}
    </button>
  {:else if isTesting(fix)}
    <div class="flex items-center justify-between text-[11.5px] text-subtle">
      <span class="font-medium tracking-wide uppercase">Test {fix.step + 1}</span>
      <span>about {testsLeft(fix)} {testsLeft(fix) === 1 ? 'test' : 'tests'} left</span>
    </div>
    <div class="mt-2 rounded-xl bg-surface-2 p-3 text-[12.5px] ring-1 ring-line ring-inset">
      {#if fix.phase === 'baseline'}
        <p><span class="font-medium">All of Velum is off</span> on this tab.</p>
      {:else}
        <p class="mb-1.5 font-medium">
          {fix.phase === 'confirm' ? 'Only this is off:' : `Off for this test (${offNow.length} of ${suspectCount}):`}
        </p>
        <ul class="grid gap-1">
          {#each offNow.slice(0, 4) as s, i (i)}
            <li class="flex items-center gap-1.5 truncate text-muted">
              <span class="size-1.5 shrink-0 rounded-full bg-warn"></span>{title(s)}
            </li>
          {/each}
          {#if offNow.length > 4}<li class="text-subtle">and {offNow.length - 4} more</li>{/if}
        </ul>
      {/if}
    </div>
    <p class="mt-3 text-[13px] font-medium">Does the page work now?</p>
    <div class="mt-2 grid grid-cols-2 gap-2">
      <button
        type="button"
        onclick={() => reply(true)}
        disabled={busy}
        class="flex items-center justify-center gap-1.5 rounded-xl bg-ok-soft py-2 text-[13px] font-medium text-ok ring-1 ring-ok/25 ring-inset transition-colors hover:ring-ok/50 disabled:opacity-60"
      >
        <Icon name="check" size={15} />It works
      </button>
      <button
        type="button"
        onclick={() => reply(false)}
        disabled={busy}
        class="flex items-center justify-center gap-1.5 rounded-xl bg-off-soft py-2 text-[13px] font-medium text-off ring-1 ring-off/25 ring-inset transition-colors hover:ring-off/50 disabled:opacity-60"
      >
        <Icon name="x" size={15} />Still broken
      </button>
    </div>
    <div class="mt-3 flex items-center justify-between text-[12px]">
      <span class="flex items-center gap-1.5 text-subtle" class:invisible={!busy}>
        <Icon name="refresh" size={13} class="animate-spin" />Reloading…
      </span>
      <button type="button" onclick={finish} disabled={busy} class="text-muted underline-offset-2 hover:text-fg hover:underline">
        Stop and restore
      </button>
    </div>
  {:else if fix.phase === 'found' && culprit}
    <p class="text-[12.5px] text-muted">The page works when Velum stops this:</p>
    <div class="mt-2 rounded-xl bg-warn-soft p-3 ring-1 ring-warn/25 ring-inset">
      <div class="truncate text-[13.5px] font-semibold" title={title(culprit)}>{title(culprit)}</div>
      <div class="mt-0.5 text-[12px] text-muted">{detail(culprit)}</div>
    </div>
    <button
      type="button"
      onclick={keep}
      disabled={busy}
      class="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-brand py-2 text-[13px] font-medium text-on-brand transition-colors hover:bg-brand-strong disabled:opacity-60"
    >
      <Icon name="check" size={15} />{culprit.kind === 'requests' ? `Allow it on ${hostname}` : `Turn it off on ${hostname}`}
    </button>
    <button
      type="button"
      onclick={finish}
      disabled={busy}
      class="mt-2 w-full rounded-xl py-2 text-[13px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-fg"
    >
      Keep blocking
    </button>
    <p class="mt-2 text-[11.5px] text-subtle">Applies to this site only. Undo it any time under Sites in the dashboard.</p>
    {#if reportLists}
      <button
        type="button"
        onclick={report}
        class="mt-2 flex w-full items-center justify-center gap-1.5 text-[12px] text-muted underline-offset-2 hover:text-fg hover:underline"
      >
        <Icon name="flag" size={13} />Report it to the list’s maintainers
      </button>
    {/if}
  {:else if fix.phase === 'not-velum'}
    <div class="flex gap-2.5 rounded-xl bg-surface-2 p-3 text-[12.5px] ring-1 ring-line ring-inset">
      <Icon name="shield" size={16} class="mt-px shrink-0 text-ok" />
      <p><span class="font-medium">Velum isn’t the cause.</span> <span class="text-muted">The page didn’t work with Velum switched off either. Protection is back on.</span></p>
    </div>
    <button type="button" onclick={finish} class="mt-3 w-full rounded-xl bg-surface-2 py-2 text-[13px] font-medium ring-1 ring-line ring-inset hover:ring-line-strong">
      Done
    </button>
  {:else}
    <div class="flex gap-2.5 rounded-xl bg-surface-2 p-3 text-[12.5px] ring-1 ring-line ring-inset">
      <Icon name="info" size={16} class="mt-px shrink-0 text-warn" />
      <p>
        <span class="font-medium">No single cause found.</span>
        <span class="text-muted">More than one part of Velum may be involved. Protection is back on; you can pause Velum on this site instead.</span>
      </p>
    </div>
    <div class="mt-3 grid grid-cols-2 gap-2">
      <button type="button" onclick={async () => { await finish(); onpause(); }} class="rounded-xl bg-brand py-2 text-[13px] font-medium text-on-brand hover:bg-brand-strong">
        Pause on this site
      </button>
      <button type="button" onclick={finish} class="rounded-xl bg-surface-2 py-2 text-[13px] font-medium ring-1 ring-line ring-inset hover:ring-line-strong">
        Done
      </button>
    </div>
  {/if}

  {#if error}<p class="mt-2 text-[12px] text-off" role="alert">{error}</p>{/if}
</section>
