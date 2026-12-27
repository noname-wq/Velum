<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Icon from '@/src/ui/components/Icon.svelte';
  import { highlight, isPaletteShortcut, rank, type Ranges } from '@/src/ui/palette';
  import { applyTheme, getSettings, getSites, KEYS, updateSettings, type GlobalSettings } from '@/src/storage/settings';
  import { getListOverrides, setListEnabled } from '@/src/lists/state';
  import { loggedTabs } from '@/src/engine/request-log-client';
  import { checkUpdatesNow } from '@/src/engine/updates-client';
  import { kv } from '@/src/platform/ext';
  import { getPolicy } from '@/src/storage/managed';
  import { buildCommands, groupLabel, SUGGESTED, type Command, type Group, type PaletteData } from './commands';
  import { t } from '@/src/i18n';

  let { open = $bindable(false) }: { open?: boolean } = $props();

  let dialog = $state<HTMLDialogElement>();
  let input = $state<HTMLInputElement>();
  let query = $state('');
  let active = $state(0);
  let data = $state<PaletteData | null>(null);
  /** Announced to screen readers and shown in the footer after a switch changes. */
  let status = $state('');
  /** The pointer only picks a row once it moves, so scrolling under a still pointer does not. */
  let pointerMoved = false;

  async function load() {
    const [settings, lists, sites, tabs, policy] = await Promise.all([
      getSettings(),
      getListOverrides(),
      getSites(),
      loggedTabs().catch(() => []),
      getPolicy(),
    ]);
    data = { settings, lists, sites, tabs, policy };
  }

  const commands = $derived(
    data
      ? buildCommands(data, {
          go: (route) => (location.hash = `#/${route}`),
          saveSettings: async (patch: Partial<GlobalSettings>) => {
            await updateSettings(patch);
            if (patch.theme) applyTheme(patch.theme);
          },
          setList: setListEnabled,
          checkUpdates: () => checkUpdatesNow().catch(() => undefined),
        })
      : [],
  );

  interface Row {
    command: Command;
    ranges: Ranges;
  }
  interface Section {
    group: Group | null;
    rows: Row[];
  }

  /** Before typing: suggestions by group. While typing: everything that matches, best first. */
  const sections = $derived.by((): Section[] => {
    if (!query.trim()) {
      return SUGGESTED.map((group) => ({
        group,
        rows: commands.filter((c) => c.group === group).map((command) => ({ command, ranges: [] })),
      }));
    }
    const rows = rank(commands, query, 60).map(({ item, match }) => ({ command: item, ranges: match.ranges }));
    return [{ group: null, rows }];
  });
  const rows = $derived(sections.flatMap((s) => s.rows));
  const optionId = (i: number) => `palette-option-${i}`;

  $effect(() => {
    void query;
    active = 0;
  });

  $effect(() => {
    if (!open || !rows.length) return;
    document.getElementById(optionId(active))?.scrollIntoView({ block: 'nearest' });
  });

  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) {
      query = '';
      status = '';
      pointerMoved = false;
      void load();
      dialog.showModal();
      void tick().then(() => input?.focus());
    } else if (!open && dialog.open) {
      dialog.close();
    }
  });

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isPaletteShortcut(e)) return;
      e.preventDefault();
      open = !open;
    };
    window.addEventListener('keydown', onKey);
    // Keep switch states current while open (the pages or the popup may change them too).
    const unwatch = kv.watch((changes) => {
      if (open && (KEYS.settings in changes || KEYS.sites in changes || KEYS.lists in changes)) void load();
    });
    return () => {
      window.removeEventListener('keydown', onKey);
      unwatch();
    };
  });

  async function run(command: Command | undefined) {
    if (!command) return;
    if (command.locked) {
      status = `${command.title}: ${t('managed_note')}`;
      return;
    }
    if (!command.keepOpen) {
      open = false;
      await command.run();
      return;
    }
    const was = command.state;
    await command.run();
    await load();
    if (was === 'on' || was === 'off') status = `${command.title}: ${STATE_LABEL[was === 'on' ? 'off' : 'on']}`;
    else if (was !== 'current') status = `${command.title}`;
    input?.focus();
  }

  function onkeydown(e: KeyboardEvent) {
    const n = rows.length;
    if (e.key === 'ArrowDown' && n) {
      e.preventDefault();
      active = (active + 1) % n;
    } else if (e.key === 'ArrowUp' && n) {
      e.preventDefault();
      active = (active - 1 + n) % n;
    } else if (e.key === 'PageDown' && n) {
      e.preventDefault();
      active = Math.min(n - 1, active + 8);
    } else if (e.key === 'PageUp' && n) {
      e.preventDefault();
      active = Math.max(0, active - 8);
    } else if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      void run(rows[active]?.command);
    }
  }

  const STATE_LABEL = { on: t('state_on'), off: t('state_off'), current: t('state_current') };
</script>

<dialog
  bind:this={dialog}
  onclose={() => (open = false)}
  onclick={(e) => {
    // A click on the backdrop lands on the dialog element itself.
    if (e.target === dialog) open = false;
  }}
  aria-label={t('palette_label')}
  class="mx-auto mt-[12vh] w-[min(640px,calc(100vw-2rem))] overflow-hidden rounded-2xl bg-surface p-0 text-fg shadow-card ring-1 ring-line backdrop:bg-fg/25 backdrop:backdrop-blur-[2px]"
>
  <div class="flex items-center gap-2.5 border-b border-line px-4">
    <Icon name="search" size={17} class="shrink-0 text-subtle" />
    <input
      bind:this={input}
      bind:value={query}
      {onkeydown}
      type="text"
      role="combobox"
      aria-label={t('palette_search_label')}
      aria-expanded="true"
      aria-controls="palette-list"
      aria-autocomplete="list"
      aria-activedescendant={rows.length ? optionId(active) : undefined}
      autocomplete="off"
      spellcheck="false"
      placeholder={t('palette_placeholder')}
      class="h-13 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-subtle focus-visible:shadow-none"
    />
    <kbd class="rounded-md bg-surface-2 px-1.5 py-0.5 font-sans text-[11px] text-subtle ring-1 ring-line ring-inset">Esc</kbd>
  </div>

  <div id="palette-list" role="listbox" tabindex="-1" aria-label={t('palette_results')} class="max-h-[min(420px,60vh)] overflow-y-auto p-2" onmousemove={() => (pointerMoved = true)}>
    {#if data && !rows.length}
      <div class="px-3 py-10 text-center text-[13.5px] text-muted">{t('palette_nothing', { query: query.trim() })}</div>
    {/if}
    {#each sections as section, s (section.group ?? s)}
      <div role="group" aria-label={section.group ? groupLabel(section.group) : t('palette_matches')}>
        {#if section.group}
          <div class="px-2.5 pt-2 pb-1 text-[11.5px] font-medium text-subtle" aria-hidden="true">{groupLabel(section.group)}</div>
        {/if}
        {#each section.rows as row (row.command.id)}
          {@const i = rows.indexOf(row)}
          {@const c = row.command}
          <div
            id={optionId(i)}
            role="option"
            tabindex="-1"
            aria-selected={i === active}
            aria-disabled={c.locked ? 'true' : undefined}
            onmouseenter={() => {
              if (pointerMoved) active = i;
            }}
            onclick={() => void run(c)}
            onkeydown={() => {}}
            class={[
              'flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2',
              i === active ? 'bg-brand-soft' : '',
            ]}
          >
            <span class={['grid size-7 shrink-0 place-items-center rounded-md', i === active ? 'text-brand' : 'bg-surface-2 text-muted']}>
              <Icon name={c.icon} size={15} />
            </span>
            <span class="min-w-0 flex-1">
              <span class="block truncate text-[13.5px] font-medium">
                {#each highlight(c.title, row.ranges) as part, p (p)}{#if part.hit}<mark class="bg-transparent text-brand">{part.text}</mark>{:else}{part.text}{/if}{/each}
              </span>
              {#if c.hint}<span class="block truncate text-[12px] text-muted">{c.hint}</span>{/if}
            </span>
            {#if !section.group}
              <span class={['shrink-0 text-[11.5px]', i === active ? 'text-muted' : 'text-subtle']}>{groupLabel(c.group)}</span>
            {/if}
            {#if c.locked}
              <span class="shrink-0 text-subtle" title={t('managed_note')}><Icon name="building" size={14} /></span>
            {/if}
            {#if c.state === 'current'}
              <span class="flex shrink-0 items-center gap-1 text-[11.5px] font-medium text-brand"><Icon name="check" size={13} />{STATE_LABEL.current}</span>
            {:else if c.state}
              <span
                class={[
                  'min-w-9 shrink-0 rounded-md px-1.5 py-0.5 text-center text-[11px] font-semibold',
                  c.state === 'on' ? 'bg-ok-soft text-ok' : 'bg-surface-3 text-muted',
                ]}
              >{STATE_LABEL[c.state]}</span>
            {/if}
          </div>
        {/each}
      </div>
    {/each}
  </div>

  <div class="flex items-center gap-4 border-t border-line bg-surface-2 px-4 py-2 text-[11.5px] text-subtle">
    <span><kbd class="font-sans">↑</kbd> <kbd class="font-sans">↓</kbd> {t('palette_move')}</span>
    <span><kbd class="font-sans">Enter</kbd> {t('palette_enter')}</span>
    <span class="ml-auto truncate text-muted" role="status" aria-live="polite">{status}</span>
  </div>
</dialog>
