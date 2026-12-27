<script lang="ts">
  import { LANGUAGE_PREFS, LOCALE_NAMES, t, type LanguagePref, type MessageKey } from '@/src/i18n';
  import { onMount } from 'svelte';
  import PageHeader from './PageHeader.svelte';
  import BackupSync from './BackupSync.svelte';
  import Toggle from '@/src/ui/components/Toggle.svelte';
  import Segmented from '@/src/ui/components/Segmented.svelte';
  import Message from '@/src/ui/components/Message.svelte';
  import ManagedNote from '@/src/ui/components/ManagedNote.svelte';
  import Icon from '@/src/ui/components/Icon.svelte';
  import { readPolicy } from '@/src/storage/managed';
  import { EMPTY_POLICY, isManaged, listLocked, settingLocked, type PolicyCheck } from '@/src/storage/managed-core';
  import {
    applyTheme,
    DEFAULT_SETTINGS,
    getSettings,
    KEYS,
    PROFILES,
    updateSettings,
    type GlobalSettings,
    type Theme,
  } from '@/src/storage/settings';
  import { getListOverrides, isEnabled, setListEnabled } from '@/src/lists/state';
  import { blockedLeakSettings, type LeakSetting, type LevelOfControl } from '@/src/engine/leaks';
  import { isAndroid, isExtension, kv, versionLabel } from '@/src/platform/ext';
  import { openShortcutSettings, readShortcuts, type Shortcut } from '@/src/engine/shortcuts-client';
  import { ISSUES_URL, LICENSE_URL, PRIVACY_URL, REPO_URL } from '@/src/links';

  /** Part of the page to show, from `#/settings?section=…` (the command palette links here). */
  let { section = null }: { section?: string | null } = $props();

  $effect(() => {
    if (section) document.getElementById(section)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  let s = $state<GlobalSettings>({ ...DEFAULT_SETTINGS });
  let lists = $state<Record<string, boolean>>({});
  /** The organisation's policy: what it locks, and entries it had that were ignored. */
  let managed = $state<PolicyCheck>({ policy: EMPTY_POLICY, problems: [] });
  const lk = (key: keyof GlobalSettings) => settingLocked(managed.policy, key);
  /** Leak settings Velum cannot change, because a policy or another extension controls them. */
  let leakBlocked = $state<Partial<Record<LeakSetting, LevelOfControl>>>({});

  let shortcuts = $state<Shortcut[]>([]);
  /** Firefox before 137 cannot open its shortcut page for an extension. */
  let shortcutsByHand = $state(false);

  onMount(() => {
    // Coming back from the browser's shortcut page shows the new keys.
    const loadShortcuts = () => void readShortcuts().then((list) => (shortcuts = list));
    loadShortcuts();
    window.addEventListener('focus', loadShortcuts);
    const load = async () => {
      [s, lists, managed] = await Promise.all([getSettings(), getListOverrides(), readPolicy()]);
      if (isExtension) leakBlocked = await blockedLeakSettings();
    };
    void load();
    // The command palette and the popup change settings too.
    const unwatch = kv.watch((changes) => {
      if (KEYS.settings in changes || KEYS.lists in changes) void load();
    });
    return () => {
      unwatch();
      window.removeEventListener('focus', loadShortcuts);
    };
  });

  const LEAKS: { key: LeakSetting; title: MessageKey; text: MessageKey }[] = [
    { key: 'blockPings', title: 'cmd_switch_blockPings', text: 'settings_blockPings_text' },
    { key: 'webrtcProxyOnly', title: 'cmd_switch_webrtcProxyOnly', text: 'settings_webrtcProxyOnly_text' },
  ];

  const blockedNote = (level: LevelOfControl) =>
    level === 'controlled_by_other_extensions'
      ? t('settings_leak_by_extension')
      : t('settings_leak_by_policy');

  // Content toggles map onto filter lists (pop-ups, widgets and app banners are under Site tweaks).
  const ROWS = [
    { list: 'adguard-cookies', title: 'settings_hide_cookies', text: 'settings_hide_cookies_text' },
  ] as const satisfies readonly { list: string; title: MessageKey; text: MessageKey }[];

  async function toggleList(id: string, value: boolean) {
    await setListEnabled(id, value);
    lists = await getListOverrides();
  }

  async function save(patch: Partial<GlobalSettings>) {
    s = await updateSettings(patch);
    if (patch.theme) applyTheme(patch.theme);
  }

  const LANGUAGES = LANGUAGE_PREFS.map((id) => ({ id, label: id === 'auto' ? t('settings_language_auto') : LOCALE_NAMES[id] }));

  const THEMES: { id: Theme; label: string }[] = [
    { id: 'system', label: t('theme_system') },
    { id: 'light', label: t('theme_light') },
    { id: 'dark', label: t('theme_dark') },
  ];

  const ABOUT_LINKS: { href: string; label: MessageKey }[] = [
    { href: REPO_URL, label: 'about_source' },
    { href: ISSUES_URL, label: 'about_issues' },
    { href: PRIVACY_URL, label: 'about_privacy' },
    { href: LICENSE_URL, label: 'about_license' },
  ];
</script>

<PageHeader title={t('nav_settings')} subtitle={t('settings_subtitle')}>
  {#snippet actions()}
    <a href="#/welcome" class="rounded-xl px-3.5 py-2 text-[13px] font-medium text-muted ring-1 ring-line transition-colors ring-inset hover:bg-surface-2 hover:text-fg">
      {t('settings_run_setup')}
    </a>
  {/snippet}
</PageHeader>

<div class="flex flex-col gap-4">
  {#if isManaged(managed.policy) || managed.problems.length}
    <!-- The organisation's policy (storage.managed): what it sets is locked below. -->
    <section class="flex gap-3 rounded-2xl bg-surface-2 p-5 ring-1 ring-line ring-inset" id="managed" aria-labelledby="managed-title">
      <Icon name="building" size={20} class="mt-0.5 shrink-0 text-muted" />
      <div class="min-w-0">
        <h2 class="text-[15px] font-semibold" id="managed-title">{t('managed_title')}</h2>
        <p class="mt-0.5 text-[13px] text-muted">{t('managed_text')}</p>
        {#if managed.problems.length}
          <p class="mt-2 text-[12.5px] break-words text-warn">{t('managed_problems', { entries: managed.problems.join(', ') })}</p>
        {/if}
      </div>
    </section>
  {/if}
  <section class="rounded-2xl bg-surface p-6 shadow-card ring-1 ring-line ring-inset">
    <h2 class="text-[15px] font-semibold">{t('settings_default_level')}</h2>
    <p class="mt-0.5 mb-4 text-[13px] text-muted">{t('settings_default_level_text')}</p>
    <div class="max-w-xl">
      <Segmented
        label={t('settings_default_level')}
        options={PROFILES}
        bind:value={s.defaultProfile}
        disabled={lk('defaultProfile')}
        onchange={(v) => save({ defaultProfile: v })}
      />
    </div>
    {#if lk('defaultProfile')}<ManagedNote class="mt-2" />{/if}
    <p class="mt-2 text-[12.5px] text-subtle">{PROFILES.find((p) => p.id === s.defaultProfile)?.hint}</p>
  </section>

  <section class="divide-y divide-line rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
    <div class="flex items-center gap-4 px-6 py-4">
      <div class="flex-1">
        <div class="text-[14px] font-medium">{t('cmd_switch_autoReject')}</div>
        <div class="text-[13px] text-muted">
          {t('settings_autoReject_text')}
        </div>
        {#if lk('autoReject')}<ManagedNote class="mt-1" />{/if}
      </div>
      <Toggle label={t('cmd_switch_autoReject')} checked={s.autoReject} disabled={lk('autoReject')} onchange={(v) => save({ autoReject: v })} />
    </div>
    {#each ROWS as row (row.list)}
      <div class="flex items-center gap-4 px-6 py-4">
        <div class="flex-1">
          <div class="text-[14px] font-medium">{t(row.title)}</div>
          <div class="text-[13px] text-muted">{t(row.text)}</div>
          {#if listLocked(managed.policy, row.list)}<ManagedNote class="mt-1" />{/if}
        </div>
        <Toggle label={t(row.title)} checked={isEnabled(row.list, lists)} disabled={listLocked(managed.policy, row.list)} onchange={(v) => toggleList(row.list, v)} />
      </div>
    {/each}
  </section>

  <section class="divide-y divide-line rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
    <div class="px-6 pt-5 pb-3">
      <h2 class="text-[15px] font-semibold">{t('settings_privacy')}</h2>
      <p class="mt-0.5 text-[13px] text-muted">{t('settings_privacy_text')}</p>
    </div>
    <div class="flex items-center gap-4 px-6 py-4">
      <div class="flex-1">
        <div class="text-[14px] font-medium">{t('cmd_switch_cleanLinks')}</div>
        <div class="text-[13px] text-muted">
          <Message key="settings_cleanLinks_text" slots={{ a: code1, b: code2, c: code3 }} />
          {#snippet code1()}<code>utm_source</code>{/snippet}
          {#snippet code2()}<code>fbclid</code>{/snippet}
          {#snippet code3()}<code>gclid</code>{/snippet}
        </div>
        {#if lk('cleanLinks')}<ManagedNote class="mt-1" />{/if}
      </div>
      <Toggle label={t('cmd_switch_cleanLinks')} checked={s.cleanLinks} disabled={lk('cleanLinks')} onchange={(v) => save({ cleanLinks: v })} />
    </div>
    <div class="flex items-center gap-4 px-6 py-4">
      <div class="flex-1">
        <div class="text-[14px] font-medium">{t('cmd_switch_unwrapLinks')}</div>
        <div class="text-[13px] text-muted">
          {t('settings_unwrapLinks_text')}
        </div>
        {#if lk('unwrapLinks')}<ManagedNote class="mt-1" />{/if}
      </div>
      <Toggle label={t('cmd_switch_unwrapLinks')} checked={s.unwrapLinks} disabled={lk('unwrapLinks')} onchange={(v) => save({ unwrapLinks: v })} />
    </div>
    <div class="flex items-center gap-4 px-6 py-4">
      <div class="flex-1">
        <div class="text-[14px] font-medium">{t('cmd_switch_gpc')}</div>
        <div class="text-[13px] text-muted">
          {t('settings_gpc_text')}
        </div>
        {#if lk('gpc')}<ManagedNote class="mt-1" />{/if}
      </div>
      <Toggle label={t('cmd_switch_gpc')} checked={s.gpc} disabled={lk('gpc')} onchange={(v) => save({ gpc: v })} />
    </div>
    {#if import.meta.env.FIREFOX}
      <div class="flex items-center gap-4 px-6 py-4">
        <div class="flex-1">
          <div class="text-[14px] font-medium">{t('cmd_switch_uncloakCname')}</div>
          <div class="text-[13px] text-muted">
            {t('settings_uncloakCname_text')}
          </div>
          {#if lk('uncloakCname')}<ManagedNote class="mt-1" />{/if}
        </div>
        <Toggle
          label={t('cmd_switch_uncloakCname')}
          checked={s.uncloakCname}
          disabled={lk('uncloakCname')}
          onchange={(v) => save({ uncloakCname: v })}
        />
      </div>
    {/if}
  </section>

  <section class="divide-y divide-line rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
    <div class="px-6 pt-5 pb-3">
      <h2 class="text-[15px] font-semibold">{t('settings_leaks')}</h2>
      <p class="mt-0.5 text-[13px] text-muted">{t('settings_leaks_text')}</p>
    </div>
    {#each LEAKS as row (row.key)}
      <div class="flex items-center gap-4 px-6 py-4">
        <div class="flex-1">
          <div class="text-[14px] font-medium">{t(row.title)}</div>
          <div class="text-[13px] text-muted">{t(row.text)}</div>
          {#if s[row.key] && leakBlocked[row.key]}
            <div class="mt-1 text-[12.5px] text-warn">{blockedNote(leakBlocked[row.key]!)}</div>
          {/if}
          {#if lk(row.key)}<ManagedNote class="mt-1" />{/if}
        </div>
        <Toggle label={t(row.title)} checked={s[row.key]} disabled={lk(row.key)} onchange={(v) => save({ [row.key]: v })} />
      </div>
    {/each}
  </section>

  <section class="divide-y divide-line rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
    <div class="flex items-center gap-4 px-6 py-4">
      <div class="flex-1">
        <div class="text-[14px] font-medium">{t('cmd_switch_clipboardGuard')}</div>
        <div class="text-[13px] text-muted">
          {t('settings_clipboardGuard_text', { list: 'uBlock filters' })}
        </div>
        {#if lk('clipboardGuard')}<ManagedNote class="mt-1" />{/if}
      </div>
      <Toggle label={t('cmd_switch_clipboardGuard')} checked={s.clipboardGuard} disabled={lk('clipboardGuard')} onchange={(v) => save({ clipboardGuard: v })} />
    </div>
    <div class="flex items-center gap-4 px-6 py-4">
      <div class="flex-1">
        <div class="text-[14px] font-medium">{t('cmd_switch_filterUpdates')}</div>
        <div class="text-[13px] text-muted">
          {t('settings_filterUpdates_text')}
        </div>
        {#if lk('filterUpdates')}<ManagedNote class="mt-1" />{/if}
      </div>
      <Toggle label={t('cmd_switch_filterUpdates')} checked={s.filterUpdates} disabled={lk('filterUpdates')} onchange={(v) => save({ filterUpdates: v })} />
    </div>
    <div class="flex items-center gap-4 px-6 py-4">
      <div class="flex-1">
        <div class="text-[14px] font-medium">{t('cmd_switch_breakageHint')}</div>
        <div class="text-[13px] text-muted">
          {t('settings_breakageHint_text')}
        </div>
        {#if lk('breakageHint')}<ManagedNote class="mt-1" />{/if}
      </div>
      <Toggle label={t('cmd_switch_breakageHint')} checked={s.breakageHint} disabled={lk('breakageHint')} onchange={(v) => save({ breakageHint: v })} />
    </div>
    <div class="flex items-center gap-4 px-6 py-4">
      <div class="flex-1">
        <div class="text-[14px] font-medium">{t('cmd_switch_privacyReport')}</div>
        <div class="text-[13px] text-muted">
          <Message key="settings_privacyReport_text" slots={{ report: reportLink }} />
          {#snippet reportLink()}<a href="#/insights" class="text-brand hover:underline">{t('nav_insights')}</a>{/snippet}
        </div>
        {#if lk('privacyReport')}<ManagedNote class="mt-1" />{/if}
      </div>
      <Toggle label={t('cmd_switch_privacyReport')} checked={s.privacyReport} disabled={lk('privacyReport')} onchange={(v) => save({ privacyReport: v })} />
    </div>
    <div class="flex items-center gap-4 px-6 py-4">
      <div class="flex-1">
        <div class="text-[14px] font-medium">{t('cmd_switch_showBadgeCount')}</div>
        <div class="text-[13px] text-muted">
          {t('settings_showBadgeCount_text')}
        </div>
        {#if lk('showBadgeCount')}<ManagedNote class="mt-1" />{/if}
      </div>
      <Toggle label={t('cmd_switch_showBadgeCount')} checked={s.showBadgeCount} disabled={lk('showBadgeCount')} onchange={(v) => save({ showBadgeCount: v })} />
    </div>
  </section>

  {#if !isAndroid}
    <section class="divide-y divide-line rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset" id="shortcuts" aria-labelledby="shortcuts-title">
      <div class="px-6 pt-5 pb-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h2 class="text-[15px] font-semibold" id="shortcuts-title">{t('settings_shortcuts')}</h2>
          <button
            type="button"
            class="rounded-lg px-3 py-1.5 text-[13px] font-medium ring-1 ring-line-strong ring-inset hover:bg-surface-2"
            onclick={async () => (shortcutsByHand = !(await openShortcutSettings()))}
          >
            {t('settings_shortcuts_change')}
          </button>
        </div>
        {#if shortcutsByHand}<p class="mt-2 text-[13px] text-warn" role="status">{t('settings_shortcuts_by_hand')}</p>{/if}
        <dl class="mt-3 space-y-2 text-[13px]">
          {#each shortcuts as row (row.id)}
            <div class="flex items-center justify-between gap-4">
              <dt class="text-muted">{t(row.title)}</dt>
              <dd>
                {#if row.keys}<kbd class="rounded-md bg-surface-2 px-2 py-0.5 font-sans text-[12px] font-medium whitespace-nowrap">{row.keys}</kbd>
                {:else}<span class="text-subtle">{t('settings_shortcuts_unset')}</span>{/if}
              </dd>
            </div>
          {/each}
        </dl>
      </div>
      <div class="flex items-center gap-4 px-6 py-4">
        <div class="flex-1">
          <div class="text-[14px] font-medium">{t('cmd_switch_contextMenu')}</div>
          <div class="text-[13px] text-muted">{t('settings_contextMenu_text')}</div>
        </div>
        <Toggle label={t('cmd_switch_contextMenu')} checked={s.contextMenu} onchange={(v) => save({ contextMenu: v })} />
      </div>
    </section>
  {/if}

  <BackupSync />

  <section class="rounded-2xl bg-surface p-6 shadow-card ring-1 ring-line ring-inset">
    <h2 class="text-[15px] font-semibold">{t('settings_appearance')}</h2>
    <p class="mt-0.5 mb-4 text-[13px] text-muted">{t('settings_appearance_text')}</p>
    <div class="max-w-xs">
      <Segmented label={t('settings_theme')} options={THEMES} bind:value={s.theme} onchange={(v) => save({ theme: v })} />
    </div>
  </section>

  <section class="rounded-2xl bg-surface p-6 shadow-card ring-1 ring-line ring-inset" id="language">
    <h2 class="text-[15px] font-semibold">{t('settings_language')}</h2>
    <p class="mt-0.5 mb-4 text-[13px] text-muted">{t('settings_language_text')}</p>
    <div class="max-w-sm">
      <!-- Velum's pages reload in the new language (App.svelte watches the setting). -->
      <select
        aria-label={t('settings_language')}
        value={s.language}
        onchange={(e) => save({ language: e.currentTarget.value as LanguagePref })}
        class="w-full rounded-lg bg-surface-2 px-3 py-2 text-[13px] text-fg ring-1 ring-line outline-none ring-inset focus:ring-2 focus:ring-brand"
      >
        {#each LANGUAGES as l (l.id)}<option value={l.id} lang={l.id === 'auto' ? undefined : l.id}>{l.label}</option>{/each}
      </select>
    </div>
  </section>

  <section class="rounded-2xl bg-surface p-6 shadow-card ring-1 ring-line ring-inset" id="about" aria-labelledby="about-title">
    <div class="flex flex-wrap items-baseline gap-x-2">
      <h2 class="text-[15px] font-semibold" id="about-title">{t('settings_about')}</h2>
      <span class="text-[13px] text-subtle tabular-nums">{versionLabel()}</span>
    </div>
    <p class="mt-0.5 mb-4 text-[13px] text-muted">{t('settings_about_text')}</p>
    <ul class="flex flex-col gap-2 text-[14px] sm:flex-row sm:flex-wrap sm:gap-x-5">
      {#each ABOUT_LINKS as link (link.href)}
        <li>
          <a href={link.href} target="_blank" rel="noreferrer" class="inline-flex items-center gap-1.5 text-brand hover:underline">
            {t(link.label)}<Icon name="external" size={13} />
          </a>
        </li>
      {/each}
    </ul>
  </section>
</div>
