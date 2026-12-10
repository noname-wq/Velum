<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from '@/src/ui/components/Icon.svelte';
  import Toggle from '@/src/ui/components/Toggle.svelte';
  import ManagedNote from '@/src/ui/components/ManagedNote.svelte';
  import { getPolicy } from '@/src/storage/managed';
  import { EMPTY_POLICY, listLocked, settingLocked } from '@/src/storage/managed-core';
  import { DEFAULT_SETTINGS, getSettings, PROFILES, updateSettings, type Profile } from '@/src/storage/settings';
  import { CATALOG, suggestedLists, type FilterList } from '@/src/lists/catalog';
  import { compiledList } from '@/src/lists/compiled';
  import { getListOverrides, isEnabled, setListsEnabled } from '@/src/lists/state';
  import { ENGINE_KEY, type EngineStatus } from '@/src/engine/rulesets';
  import { kv } from '@/src/platform/ext';
  import { fmt, t, type MessageKey } from '@/src/i18n';
  import { listDescription, listName } from '@/src/lists/texts';

  /** The list that hides cookie banners left on the page. */
  const COOKIE_LIST = 'adguard-cookies';
  const STEPS: readonly MessageKey[] = ['welcome_step_protection', 'welcome_step_languages', 'welcome_step_cookies'];

  // Only lists this build contains can be offered.
  const REGIONAL = CATALOG.filter((l) => l.category === 'regional' && compiledList(l.id));
  const languages = navigator.languages?.length ? navigator.languages : [navigator.language];
  const suggested = suggestedLists(languages).filter((id) => REGIONAL.some((l) => l.id === id));
  const others = REGIONAL.filter((l) => !suggested.includes(l.id));

  const rules = (id: string) => compiledList(id)?.networkRules ?? 0;

  let step = $state(0);
  let loaded = $state(false);
  let saving = $state(false);
  let profile = $state<Profile>(DEFAULT_SETTINGS.defaultProfile);
  let regional = $state<Record<string, boolean>>({});
  let autoReject = $state(DEFAULT_SETTINGS.autoReject);
  let hideBanners = $state(true);
  let showOthers = $state(false);
  /** Lists enabled before setup, which already count against the rule budget. */
  let enabledBefore = $state<string[]>([]);
  let available = $state<number | null>(null);
  /** The organisation's policy: choices it sets are shown locked and not written on “Finish”. */
  let policy = $state(EMPTY_POLICY);
  const profileLocked = $derived(settingLocked(policy, 'defaultProfile'));

  onMount(async () => {
    const [settings, overrides, engine, p] = await Promise.all([
      getSettings(),
      getListOverrides(),
      kv.get<EngineStatus | null>(ENGINE_KEY, null),
      getPolicy(),
    ]);
    policy = p;
    profile = settings.defaultProfile;
    autoReject = settings.autoReject;
    hideBanners = isEnabled(COOKIE_LIST, overrides);
    // Keep the user's earlier choices; otherwise suggest lists for the browser's languages.
    regional = Object.fromEntries(REGIONAL.map((l) => [l.id, overrides[l.id] ?? suggested.includes(l.id)]));
    enabledBefore = REGIONAL.filter((l) => isEnabled(l.id, overrides)).map((l) => l.id);
    available = engine?.availableRules ?? null;
    showOthers = others.some((l) => regional[l.id]);
    loaded = true;
  });

  /** Rules the picked regional lists add on top of what is already enabled. */
  const addedRules = $derived(
    REGIONAL.filter((l) => regional[l.id] && !enabledBefore.includes(l.id)).reduce((n, l) => n + rules(l.id), 0),
  );
  const overBudget = $derived(available !== null && addedRules > available);

  async function finish() {
    saving = true;
    try {
      // What the organisation's policy sets stays the user's own choice underneath: leave it as stored.
      const lists = Object.entries({ ...regional, [COOKIE_LIST]: hideBanners }).filter(([id]) => !listLocked(policy, id));
      await setListsEnabled(Object.fromEntries(lists));
      await updateSettings({
        ...(profileLocked ? {} : { defaultProfile: profile }),
        ...(settingLocked(policy, 'autoReject') ? {} : { autoReject }),
      });
      location.hash = '#/overview';
    } finally {
      saving = false;
    }
  }
</script>

<div class="mx-auto max-w-2xl">
  <div class="flex items-center gap-2 text-[13px] font-medium text-brand"><Icon name="sparkle" size={15} /> {t('welcome_kicker')}</div>
  <h1 class="mt-2 text-[26px] leading-tight font-semibold tracking-tight">{t('welcome_title')}</h1>
  <p class="mt-1.5 text-[14px] text-muted">
    {t('welcome_intro')}
  </p>

  <ol class="mt-6 flex gap-2" aria-label={t('welcome_steps')}>
    {#each STEPS as label, i (label)}
      <li class="flex-1" aria-current={i === step ? 'step' : undefined}>
        <div class={['h-1 rounded-full transition-colors', i <= step ? 'bg-brand' : 'bg-surface-3']}></div>
        <div class={['mt-2 text-[12px] font-medium', i === step ? 'text-fg' : 'text-subtle']}>{i + 1}. {t(label)}</div>
      </li>
    {/each}
  </ol>

  <section class="mt-5 rounded-2xl bg-surface p-6 shadow-card ring-1 ring-line ring-inset">
    {#if step === 0}
      <h2 class="text-[16px] font-semibold">{t('welcome_strict_title')}</h2>
      <p class="mt-0.5 text-[13px] text-muted">{t('welcome_strict_body')}</p>
      <div class="mt-4 flex flex-col gap-2" role="radiogroup" aria-label={t('protection_level')}>
        {#each PROFILES as p (p.id)}
          <button
            type="button"
            role="radio"
            aria-checked={profile === p.id}
            disabled={profileLocked}
            onclick={() => (profile = p.id)}
            class={[
              'flex items-start gap-3 rounded-xl px-4 py-3 text-left ring-1 transition-colors ring-inset',
              profile === p.id ? 'bg-brand-soft ring-brand' : 'ring-line hover:bg-surface-2',
              'disabled:cursor-not-allowed disabled:opacity-60',
            ]}
          >
            <span
              class={[
                'mt-0.5 grid size-4 shrink-0 place-items-center rounded-full ring-1 ring-inset',
                profile === p.id ? 'bg-brand ring-brand' : 'ring-line-strong',
              ]}
            >
              {#if profile === p.id}<span class="size-1.5 rounded-full bg-on-brand"></span>{/if}
            </span>
            <span class="flex-1">
              <span class="flex items-center gap-2 text-[14px] font-medium">
                {p.label}
                {#if p.id === DEFAULT_SETTINGS.defaultProfile}
                  <span class="rounded bg-surface-3 px-1.5 py-px text-[10.5px] font-medium text-muted">{t('welcome_recommended')}</span>
                {/if}
              </span>
              <span class="mt-0.5 block text-[13px] text-muted">{p.hint}</span>
            </span>
          </button>
        {/each}
      </div>
      {#if profileLocked}<ManagedNote class="mt-2" />{/if}
    {:else if step === 1}
      <h2 class="text-[16px] font-semibold">{t('welcome_languages_title')}</h2>
      <p class="mt-0.5 text-[13px] text-muted">
        {t('welcome_languages_body')}
      </p>
      {#snippet row(l: FilterList, suggestion: boolean)}
        <div class="flex items-center gap-4 py-3">
          <div class="flex-1">
            <div class="flex items-center gap-2 text-[14px] font-medium">
              {listName(l)}
              {#if suggestion}<span class="rounded bg-brand-soft px-1.5 py-px text-[10.5px] font-medium text-brand">{t('welcome_suggested')}</span>{/if}
            </div>
            <div class="text-[13px] text-muted">{listDescription(l)} {t('welcome_network_rules', { count: fmt(rules(l.id)) })}</div>
            {#if listLocked(policy, l.id)}<ManagedNote class="mt-1" />{/if}
          </div>
          <Toggle label={t('lists_enable', { name: listName(l) })} bind:checked={regional[l.id]} disabled={listLocked(policy, l.id)} />
        </div>
      {/snippet}
      <div class="mt-3 divide-y divide-line">
        {#each suggested as id (id)}
          {@render row(REGIONAL.find((l) => l.id === id)!, true)}
        {/each}
      </div>
      {#if !suggested.length}
        <p class="mt-3 rounded-xl bg-surface-2 px-4 py-3 text-[13px] text-muted">
          {t('welcome_no_suggestion')}
        </p>
      {/if}
      {#if others.length}
        {#if showOthers}
          <div class="mt-2 border-t border-line pt-2">
            <div class="pt-2 text-[12px] font-medium text-subtle uppercase">{t('welcome_other_languages')}</div>
            <div class="divide-y divide-line">
              {#each others as l (l.id)}{@render row(l, false)}{/each}
            </div>
          </div>
        {:else}
          <button type="button" class="mt-3 text-[13px] font-medium text-brand hover:underline" onclick={() => (showOthers = true)}>
            {t('welcome_show_others', { count: others.length })}
          </button>
        {/if}
      {/if}
      {#if overBudget}
        <p class="mt-4 rounded-xl bg-warn-soft px-4 py-3 text-[13px]">
          {t('welcome_over_budget', { added: fmt(addedRules), available: fmt(available ?? 0) })}
        </p>
      {/if}
    {:else}
      <h2 class="text-[16px] font-semibold">{t('welcome_step_cookies')}</h2>
      <p class="mt-0.5 text-[13px] text-muted">{t('welcome_cookies_body')}</p>
      <div class="mt-3 divide-y divide-line">
        <div class="flex items-center gap-4 py-3">
          <div class="flex-1">
            <div class="text-[14px] font-medium">{t('cmd_switch_autoReject')}</div>
            <div class="text-[13px] text-muted">
              {t('welcome_autoReject_text')}
            </div>
            {#if settingLocked(policy, 'autoReject')}<ManagedNote class="mt-1" />{/if}
          </div>
          <Toggle label={t('cmd_switch_autoReject')} bind:checked={autoReject} disabled={settingLocked(policy, 'autoReject')} />
        </div>
        <div class="flex items-center gap-4 py-3">
          <div class="flex-1">
            <div class="text-[14px] font-medium">{t('settings_hide_cookies')}</div>
            <div class="text-[13px] text-muted">{t('welcome_hide_text')}</div>
            {#if listLocked(policy, COOKIE_LIST)}<ManagedNote class="mt-1" />{/if}
          </div>
          <Toggle label={t('settings_hide_cookies')} bind:checked={hideBanners} disabled={listLocked(policy, COOKIE_LIST)} />
        </div>
      </div>
    {/if}
  </section>

  <div class="mt-5 flex items-center gap-3">
    {#if step > 0}
      <button
        type="button"
        onclick={() => step--}
        class="rounded-xl px-4 py-2 text-[13.5px] font-medium text-muted ring-1 ring-line transition-colors ring-inset hover:bg-surface-2 hover:text-fg"
      >
        {t('back')}
      </button>
    {:else}
      <a href="#/overview" class="text-[13px] text-subtle hover:text-fg">{t('welcome_skip')}</a>
    {/if}
    <span class="flex-1"></span>
    {#if step < STEPS.length - 1}
      <button
        type="button"
        disabled={!loaded}
        onclick={() => step++}
        class="rounded-xl bg-brand px-5 py-2 text-[13.5px] font-medium text-on-brand transition-colors hover:bg-brand-strong disabled:opacity-50"
      >
        {t('continue')}
      </button>
    {:else}
      <button
        type="button"
        disabled={!loaded || saving}
        onclick={finish}
        class="inline-flex items-center gap-2 rounded-xl bg-brand px-5 py-2 text-[13.5px] font-medium text-on-brand transition-colors hover:bg-brand-strong disabled:opacity-50"
      >
        <Icon name="check" size={15} /> {t('welcome_finish')}
      </button>
    {/if}
  </div>
</div>
