<script lang="ts">
  import { onMount } from 'svelte';
  import Logo from '@/src/ui/components/Logo.svelte';
  import Icon, { type IconName } from '@/src/ui/components/Icon.svelte';
  import Toggle from '@/src/ui/components/Toggle.svelte';
  import Segmented from '@/src/ui/components/Segmented.svelte';
  import AnimatedNumber from '@/src/ui/components/AnimatedNumber.svelte';
  import ManagedNote from '@/src/ui/components/ManagedNote.svelte';
  import { getPolicy } from '@/src/storage/managed';
  import { EMPTY_POLICY, listLocked, settingLocked, siteLocked } from '@/src/storage/managed-core';
  import FixSite from './FixSite.svelte';
  import { getFixState } from '@/src/engine/fix-client';
  import { clearBreakageHint, describeReason, getBreakageHint } from '@/src/engine/breakage-client';
  import type { HintReason } from '@/src/engine/breakage-core';
  import type { FixState } from '@/src/engine/fix-core';
  import {
    applyTheme,
    getSettings,
    getSites,
    getStats,
    pauseSite,
    resumeSite,
    setSiteAutoReject,
    setSiteProfile,
    atLeast,
    PROFILES,
    DEFAULT_SETTINGS,
    DEFAULT_STATS,
    type Profile,
  } from '@/src/storage/settings';
  import { getPauses, type Pause, type PauseKind } from '@/src/storage/pauses';
  import { siteState } from '@/src/storage/site-state';
  import { versionLabel, getActiveTab, isExtension, openDashboard, reloadTab, type ActiveTab } from '@/src/platform/ext';
  import { getPageCounts } from '@/src/engine/page-stats';
  import { emptyCounts } from '@/src/engine/categories';
  import { getListOverrides, isEnabled, setTweak } from '@/src/lists/state';
  import { TWEAKS, tweakGroupsFor, tweakOn, type Tweak } from '@/src/lists/tweaks';
  import { startZapper } from '@/src/engine/zapper-client';
  import { allowAtLevel, pageLevelBlocks } from '@/src/engine/levels-client';
  import type { LevelBlock } from '@/src/engine/levels-core';
  import { fmt, t, tParts } from '@/src/i18n';
  import { tweakDescription, tweakGroupName, tweakTitle } from '@/src/lists/texts';

  const COOKIE_LIST = 'adguard-cookies';

  let tab = $state<ActiveTab>({ id: null, url: null, hostname: null, favIconUrl: null });
  let enabled = $state(true);
  /** The site's temporary pause; null while protected or paused until turned back on. */
  let pause = $state<Pause | null>(null);
  const PAUSE_OPTIONS: { id: PauseKind | 'always'; label: string }[] = [
    { id: '10min', label: t('pause_10min') },
    { id: 'hour', label: t('pause_hour') },
    { id: 'tab', label: t('pause_tab') },
    { id: 'always', label: t('pause_always') },
  ];
  const pauseEnds = $derived(
    pause?.until !== undefined
      ? t('pause_ends_at', { time: new Date(pause.until).toLocaleTimeString(document.documentElement.lang, { hour: 'numeric', minute: '2-digit' }) })
      : pause
        ? t('pause_ends_tab')
        : t('pause_ends_never'),
  );
  let profile = $state<Profile>('balanced');
  /** Hosts the pause and the level come from: a parent domain's cover its subdomains. */
  let pausedAt = $state<string | null>(null);
  let profileAt = $state<string | null>(null);
  let settings = $state({ ...DEFAULT_SETTINGS });
  let stats = $state({ ...DEFAULT_STATS });
  let counts = $state(emptyCounts());
  let needsReload = $state(false);
  let ready = $state(false);
  let fixOpen = $state(false);
  let fix = $state<FixState | null>(null);
  /** Frames, fonts and scripts the Strict or Lockdown level blocked on the page. */
  let levelBlocked = $state<LevelBlock[]>([]);
  /** Hosts allowed from here since the popup opened. */
  let levelAllowedNow = $state<string[]>([]);
  /** Why the page looks broken, when it does (breakage hint). */
  let hint = $state<HintReason[] | null>(null);

  const supported = $derived(tab.hostname !== null);
  /** The organisation's policy: what it sets for this site is locked here. */
  let policy = $state(EMPTY_POLICY);
  const pauseLocked = $derived(!!tab.hostname && siteLocked(policy, tab.hostname, 'enabled'));
  const levelLocked = $derived(!!tab.hostname && siteLocked(policy, tab.hostname, 'profile'));
  const cookiesLocked = $derived(
    settingLocked(policy, 'autoReject') || listLocked(policy, COOKIE_LIST) || (!!tab.hostname && siteLocked(policy, tab.hostname, 'autoReject')),
  );
  const tweakLocked = (t: Tweak) => !!t.list && listLocked(policy, t.list);
  let lists = $state<Record<string, boolean>>({});
  /** Site tweaks for the page's site (YouTube, X…), with the group's name. */
  const siteTweaks = $derived(
    tab.hostname
      ? tweakGroupsFor(tab.hostname).flatMap((g) => TWEAKS.filter((t) => t.group === g.id).map((t) => ({ tweak: t, site: tweakGroupName(g) })))
      : [],
  );
  const tweakIsOn = (t: Tweak) => tweakOn(t, settings.tweaks, (id) => isEnabled(id, lists));
  async function onTweak(t: Tweak, value: boolean) {
    await setTweak(t, value);
    [settings, lists] = await Promise.all([getSettings(), getListOverrides()]);
    needsReload = true;
  }
  /** The level comes from a parent domain, where a change goes too. */
  const profileInherited = $derived(profileAt !== null && profileAt !== tab.hostname);
  const profileHint = $derived(PROFILES.find((p) => p.id === profile)?.hint ?? '');
  const share = (n: number) => (counts.total ? `${(n / counts.total) * 100}%` : '0%');

  onMount(async () => {
    const [t, s, st, p] = await Promise.all([getActiveTab(), getSettings(), getStats(), getPolicy()]);
    tab = t;
    policy = p;
    settings = s;
    stats = isExtension ? st : { ...st, lifetimeBlocked: 12480 };
    applyTheme(s.theme);
    lists = await getListOverrides();
    cookiesOn = isEnabled(COOKIE_LIST, lists);
    profile = s.defaultProfile;
    if (t.hostname) {
      const site = await readSite();
      counts = await getPageCounts(t.id);
      if (site.enabled && atLeast(profile, 'strict')) levelBlocked = await pageLevelBlocks(t.id);
      if (t.id !== null) {
        fix = await getFixState(t.id);
        fixOpen = fix !== null;
        if (s.breakageHint) hint = await getBreakageHint(t.id, t.hostname, { paused: !site.enabled, fixing: fix !== null });
      }
    }
    ready = true;
  });

  /** The site's state as the engine applies it, with where it is set. */
  async function readSite() {
    const host = tab.hostname ?? '';
    const [sites, pauses] = await Promise.all([getSites(), getPauses()]);
    const site = siteState(sites, settings.defaultProfile, host);
    enabled = site.enabled;
    pausedAt = site.pausedAt ?? null;
    pause = site.pausedAt ? (pauses[site.pausedAt] ?? null) : null;
    profile = site.profile;
    profileAt = site.profileAt ?? null;
    cookiesOffAt = site.autoRejectOffAt ?? null;
    return site;
  }

  async function dismissHint() {
    hint = null;
    await clearBreakageHint(tab.id, true);
  }

  async function onToggle(value: boolean) {
    if (!tab.hostname) return;
    hint = null;
    if (value) await resumeSite(tab.hostname);
    else await pauseSite(tab.hostname, 'always', tab.id ?? -1);
    await readSite();
    needsReload = true;
  }

  async function onPauseLength(kind: PauseKind | 'always') {
    if (!tab.hostname || tab.id === null) return;
    await pauseSite(tab.hostname, kind, tab.id);
    await readSite();
  }

  async function onProfile(value: Profile) {
    if (!tab.hostname) return;
    await setSiteProfile(tab.hostname, value === settings.defaultProfile ? undefined : value);
    await readSite();
    needsReload = true;
  }

  async function allowLevelBlock(host: string) {
    if (!tab.hostname) return;
    await allowAtLevel(tab.hostname, host);
    levelAllowedNow = [...levelAllowedNow, host];
    needsReload = true;
  }

  async function reload() {
    // A reload to apply a change is no sign of a broken page.
    await clearBreakageHint(tab.id);
    await reloadTab(tab.id);
    window.close();
  }

  // Cookie banners on this site: rejected automatically (a setting) and hidden by
  // the "Cookie notices" list. Switched off here, both leave the site's banner to
  // the user; Settings has the switches for every site.
  let cookiesOn = $state(true);
  /** The host whose banners are left to the user: this site or a parent domain. */
  let cookiesOffAt = $state<string | null>(null);
  /** Neither works on any site; the switch is in Settings. */
  const cookiesOffEverywhere = $derived(!cookiesOn && !settings.autoReject);
  /** Relaxed never changes pages. */
  const cookiesApply = $derived(enabled && profile !== 'relaxed');
  const cookiesActive = $derived(cookiesApply && !cookiesOffEverywhere && cookiesOffAt === null);
  const cookieCaption = $derived(
    cookiesLocked
      ? t('managed_note')
      : !enabled
        ? t('popup_paused_site')
        : !cookiesApply
          ? t('popup_cookies_relaxed')
          : cookiesOffEverywhere
            ? t('popup_cookies_shown')
            : cookiesOffAt
              ? t('popup_cookies_shown_on', { site: cookiesOffAt })
              : cookiesOn && settings.autoReject
                ? t('popup_cookies_rejected_hidden')
                : settings.autoReject
                  ? t('popup_cookies_rejected')
                  : t('popup_cookies_hidden'),
  );
  async function toggleCookies() {
    if (!tab.hostname) return;
    if (cookiesOffEverywhere) return openDashboard('settings');
    await setSiteAutoReject(tab.hostname, cookiesOffAt !== null);
    await readSite();
    needsReload = true;
  }

  const since = $derived(
    new Date(stats.since).toLocaleDateString(document.documentElement.lang, { month: 'short', day: 'numeric' }),
  );

  interface Action {
    icon: IconName;
    title: string;
    caption: string;
    soon?: boolean;
    disabled?: boolean;
    active?: boolean;
    /** Switches: whether it is on. */
    pressed?: boolean;
    run?: () => void;
  }
  const actions = $derived<Action[]>([
    {
      icon: 'crosshair',
      title: t('popup_hide_element'),
      caption: enabled ? t('popup_hide_element_caption') : t('popup_paused_site'),
      disabled: !enabled,
      run: async () => {
        if (await startZapper(tab.id)) window.close();
      },
    },
    { icon: 'wrench', title: t('fix_title'), caption: t('popup_fix_caption'), run: () => (fixOpen = true) },
    { icon: 'activity', title: t('popup_request_log'), caption: t('popup_request_log_caption'), run: () => openDashboard(tab.id !== null ? `logger?tab=${tab.id}` : 'logger') },
    {
      icon: 'cookie',
      title: t('popup_cookie_banners'),
      caption: cookieCaption,
      active: cookiesActive,
      disabled: cookiesLocked || !cookiesApply,
      pressed: cookiesOffEverywhere ? undefined : cookiesActive,
      run: toggleCookies,
    },
  ]);
</script>

<main class="flex w-[360px] flex-col mobile:w-full gap-3 bg-bg p-3 text-fg" class:opacity-0={!ready}>
  <!-- Header -->
  <header class="flex items-center justify-between px-1">
    <div class="flex items-center gap-2">
      <Logo size={26} />
      <span class="text-[15px] font-semibold tracking-tight">Velum</span>
    </div>
    <button
      type="button"
      class="grid size-8 place-items-center rounded-lg text-muted transition-colors hover:bg-surface-2 hover:text-fg"
      title={t('popup_open_dashboard')}
      aria-label={t('popup_open_dashboard')}
      onclick={() => openDashboard()}
    >
      <Icon name="sliders" />
    </button>
  </header>

  {#if supported && fixOpen && tab.id !== null && tab.hostname}
    <FixSite
      tabId={tab.id}
      hostname={tab.hostname}
      pageUrl={tab.url}
      bind:fix
      canPause={!pauseLocked}
      onclose={() => {
        fixOpen = false;
        hint = null;
      }}
      onpause={async () => {
        enabled = false;
        await onToggle(false);
        await reload();
      }}
    />
  {:else if supported}
    {#if hint && enabled}
      <!-- Breakage hint: decided on this device from reloads and script errors -->
      <section class="rounded-2xl bg-warn-soft p-3.5 ring-1 ring-warn/25 ring-inset" aria-live="polite">
        <div class="flex gap-2.5">
          <Icon name="info" size={17} class="mt-px shrink-0 text-warn" />
          <div class="min-w-0 flex-1">
            <h2 class="text-[13px] font-semibold">{t('hint_title')}</h2>
            {#each hint as r (r.kind)}
              <p class="mt-0.5 text-[12px] text-muted">{describeReason(r)}</p>
            {/each}
          </div>
        </div>
        <div class="mt-3 grid grid-cols-[1fr_auto] gap-2">
          <button
            type="button"
            onclick={() => (fixOpen = true)}
            class="flex items-center justify-center gap-1.5 rounded-xl bg-brand py-2 text-[13px] font-medium text-on-brand transition-colors hover:bg-brand-strong"
          >
            <Icon name="wrench" size={15} />{t('fix_title')}
          </button>
          <button
            type="button"
            onclick={dismissHint}
            class="rounded-xl px-3 py-2 text-[13px] font-medium text-muted transition-colors hover:bg-surface hover:text-fg"
          >
            {t('hint_not_now')}
          </button>
        </div>
      </section>
    {/if}
    <!-- Site card -->
    <section
      class={[
        'rounded-2xl p-4 ring-1 ring-inset transition-colors duration-300',
        enabled ? 'bg-surface ring-line shadow-card' : 'bg-off-soft ring-off/25',
      ]}
    >
      <div class="flex items-center gap-3">
        <div class="grid size-10 shrink-0 place-items-center overflow-hidden rounded-xl bg-surface-2 ring-1 ring-line">
          {#if tab.favIconUrl}
            <img src={tab.favIconUrl} alt="" class="size-5" />
          {:else}
            <Icon name="globe" class="text-muted" />
          {/if}
        </div>
        <div class="min-w-0 flex-1">
          <div class="truncate text-[14px] font-semibold" title={tab.hostname}>{tab.hostname}</div>
          <div class="flex items-center gap-1.5 text-[12px] text-muted">
            <span class={['size-1.5 rounded-full', enabled ? 'bg-ok' : 'bg-off']}></span>
            {enabled ? t('popup_protected') : pausedAt && pausedAt !== tab.hostname ? t('popup_paused_by', { site: pausedAt }) : t('popup_paused_site')}
          </div>
        </div>
        <Toggle size="lg" label={t('popup_protection_toggle')} bind:checked={enabled} disabled={pauseLocked} onchange={onToggle} />
      </div>
      {#if pauseLocked}<ManagedNote class="mt-2 justify-end" />{/if}

      {#if enabled}
        <div class="mt-4 flex items-end justify-between">
          <div>
            <div class="text-[34px] leading-none font-semibold tracking-tight">
              <AnimatedNumber value={counts.total} />
            </div>
            <div class="mt-1 text-[12px] text-muted">{t('popup_blocked_on_page')}</div>
          </div>
          <dl class="grid grid-cols-[auto_auto] gap-x-3 gap-y-0.5 text-[12px]">
            <dt class="flex items-center gap-1.5 text-muted"><span class="size-2 rounded-sm bg-cat-ads"></span>{t('category_ads')}</dt>
            <dd class="text-right font-medium tabular-nums">{counts.ads}</dd>
            <dt class="flex items-center gap-1.5 text-muted"><span class="size-2 rounded-sm bg-cat-trackers"></span>{t('category_trackers')}</dt>
            <dd class="text-right font-medium tabular-nums">{counts.trackers}</dd>
            <dt class="flex items-center gap-1.5 text-muted"><span class="size-2 rounded-sm bg-cat-annoyances"></span>{t('category_annoyances')}</dt>
            <dd class="text-right font-medium tabular-nums">{counts.annoyances}</dd>
          </dl>
        </div>
        <div class="mt-3 flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-surface-3" aria-hidden="true">
          <span class="bg-cat-ads transition-[width] duration-700" style:width={share(counts.ads)}></span>
          <span class="bg-cat-trackers transition-[width] duration-700" style:width={share(counts.trackers)}></span>
          <span class="bg-cat-annoyances transition-[width] duration-700" style:width={share(counts.annoyances)}></span>
        </div>
      {:else}
        <p class="mt-3 text-[12.5px] leading-relaxed text-muted">
          {#each tParts('popup_paused_body') as part, i (i)}{#if i % 2}<span class="font-medium text-fg">{pausedAt ?? tab.hostname}</span>{:else}{part}{/if}{/each}
        </p>
        {#if !pauseLocked}
          <h3 class="mt-3 mb-1.5 text-[12px] font-medium text-muted">{t('pause_length')}</h3>
          <Segmented label={t('pause_length')} options={PAUSE_OPTIONS} value={pause?.kind ?? 'always'} onchange={onPauseLength} />
          <p class="mt-1.5 text-[12px] text-muted" aria-live="polite">{pauseEnds}</p>
        {/if}
      {/if}

      {#if needsReload}
        <button
          type="button"
          onclick={reload}
          class="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-brand py-2 text-[13px] font-medium text-on-brand transition-colors hover:bg-brand-strong"
        >
          <Icon name="refresh" size={15} /> {t('popup_reload_apply')}
        </button>
      {/if}
    </section>

    <!-- Protection level -->
    <section class="rounded-2xl bg-surface p-3 shadow-card ring-1 ring-line ring-inset" class:opacity-60={!enabled}>
      <div class="mb-2 flex items-center justify-between px-1">
        <h2 class="text-[12px] font-semibold tracking-wide text-muted uppercase">{t('protection_level')}</h2>
        <span class="min-w-0 truncate rounded-md bg-surface-2 px-1.5 py-0.5 text-[10.5px] font-medium text-subtle">{profileInherited ? profileAt : t('popup_this_site')}</span>
      </div>
      <Segmented label={t('protection_level')} options={PROFILES} bind:value={profile} disabled={!enabled || levelLocked} onchange={onProfile} />
      <p class="mt-2 px-1 text-[12px] text-muted">{profileHint}</p>
      {#if profileInherited}<p class="mt-1 px-1 text-[12px] text-muted">{t('popup_level_from', { site: profileAt ?? '' })}</p>{/if}
      {#if levelLocked}<ManagedNote class="mt-1 px-1" />{/if}
      {#if levelBlocked.length && enabled && atLeast(profile, 'strict')}
        <div class="mt-2 rounded-xl bg-surface-2 p-2" role="group" aria-label={t('popup_level_blocked')}>
          <p class="px-1 pb-1 text-[11.5px] text-muted">{t('popup_level_blocked')}</p>
          <ul class="max-h-32 overflow-y-auto">
            {#each levelBlocked as b (b.host)}
              <li class="flex items-center gap-2 py-0.5 pl-1 text-[12.5px]">
                <span class="min-w-0 flex-1 truncate font-medium" title={b.host}>{b.host}</span>
                <span class="shrink-0 text-[11px] text-subtle tabular-nums">{fmt(b.count)}</span>
                {#if levelAllowedNow.includes(b.host)}
                  <span class="inline-flex shrink-0 items-center gap-1 px-1.5 text-[11.5px] text-ok"><Icon name="check" size={12} />{t('popup_level_allowed')}</span>
                {:else}
                  <button
                    type="button"
                    class="shrink-0 rounded-md px-1.5 py-0.5 text-[11.5px] font-medium text-brand hover:bg-surface-3"
                    aria-label={t('popup_level_allow_host', { host: b.host, site: tab.hostname ?? '' })}
                    onclick={() => allowLevelBlock(b.host)}
                  >{t('popup_level_allow')}</button>
                {/if}
              </li>
            {/each}
          </ul>
        </div>
      {/if}
    </section>

    {#if siteTweaks.length && enabled}
      <!-- Site tweaks for this site -->
      <section class="rounded-2xl bg-surface p-3 shadow-card ring-1 ring-line ring-inset">
        <div class="mb-1 flex items-center justify-between px-1">
          <h2 class="text-[12px] font-semibold tracking-wide text-muted uppercase">{t('popup_site_tweaks', { site: siteTweaks[0]!.site })}</h2>
          <button type="button" class="text-[11.5px] font-medium text-brand hover:underline" onclick={() => openDashboard('tweaks')}>
            {t('popup_all_tweaks')}
          </button>
        </div>
        {#each siteTweaks as { tweak } (tweak.id)}
          <div class="flex items-center gap-3 px-1 py-1.5">
            <span class="min-w-0 flex-1 truncate text-[13px]" title={tweakDescription(tweak)}>{tweakTitle(tweak)}</span>
            <Toggle label={tweakTitle(tweak)} checked={tweakIsOn(tweak)} disabled={tweakLocked(tweak)} onchange={(v) => onTweak(tweak, v)} />
          </div>
        {/each}
      </section>
    {/if}

    <!-- Quick actions -->
    <section class="grid grid-cols-2 gap-2">
      {#each actions as a (a.title)}
        <button
          type="button"
          disabled={a.soon || a.disabled}
          aria-pressed={a.pressed}
          onclick={a.run}
          class={[
            'group relative flex items-start gap-2.5 rounded-xl p-3 text-left ring-1 ring-inset transition-all',
            'disabled:cursor-default',
            a.active ? 'bg-brand-soft ring-brand/30' : 'bg-surface ring-line hover:ring-line-strong',
            !a.soon && !a.disabled && 'hover:-translate-y-px hover:shadow-card',
          ]}
        >
          <span class={['mt-0.5', a.active ? 'text-brand' : 'text-muted group-hover:text-fg', (a.soon || a.disabled) && 'opacity-50']}>
            <Icon name={a.icon} size={17} />
          </span>
          <span class={['min-w-0', (a.soon || a.disabled) && 'opacity-50']}>
            <span class="block text-[13px] font-medium">{a.title}</span>
            <span class="block truncate text-[11.5px] text-muted" title={a.caption}>{a.caption}</span>
          </span>
        </button>
      {/each}
    </section>
  {:else}
    <section class="rounded-2xl bg-surface p-5 text-center shadow-card ring-1 ring-line ring-inset">
      <div class="mx-auto grid size-11 place-items-center rounded-xl bg-surface-2 text-muted">
        <Icon name="shield" size={22} />
      </div>
      <h1 class="mt-3 text-[14px] font-semibold">{t('popup_unsupported_title')}</h1>
      <p class="mt-1 text-[12.5px] text-muted">{t('popup_unsupported_body')}</p>
    </section>
  {/if}

  <!-- Footer -->
  <footer class="flex items-center justify-between px-1 pt-0.5 text-[11.5px] text-subtle">
    <span class="flex items-center gap-1.5">
      <Icon name="shield" size={13} />
      <span>{#each tParts('popup_blocked_since') as part, i (i)}{#if i % 2 === 0}{part}{:else if part === 'count'}<span class="font-medium text-muted tabular-nums">{fmt(stats.lifetimeBlocked)}</span>{:else}{since}{/if}{/each}</span>
    </span>
    <span>{versionLabel()}</span>
  </footer>
</main>
