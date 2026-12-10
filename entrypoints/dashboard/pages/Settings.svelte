<script lang="ts">
  import { LANGUAGE_PREFS, LOCALE_NAMES, t } from '@/src/i18n';
  import { onMount } from 'svelte';
  import PageHeader from './PageHeader.svelte';
  import BackupSync from './BackupSync.svelte';
  import Toggle from '@/src/ui/components/Toggle.svelte';
  import Segmented from '@/src/ui/components/Segmented.svelte';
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
  import { isExtension, kv } from '@/src/platform/ext';

  /** Part of the page to show, from `#/settings?section=…` (the command palette links here). */
  let { section = null }: { section?: string | null } = $props();

  $effect(() => {
    if (section) document.getElementById(section)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  let s = $state<GlobalSettings>({ ...DEFAULT_SETTINGS });
  let lists = $state<Record<string, boolean>>({});
  /** Leak settings Velum cannot change, because a policy or another extension controls them. */
  let leakBlocked = $state<Partial<Record<LeakSetting, LevelOfControl>>>({});

  onMount(() => {
    const load = async () => {
      [s, lists] = await Promise.all([getSettings(), getListOverrides()]);
      if (isExtension) leakBlocked = await blockedLeakSettings();
    };
    void load();
    // The command palette and the popup change settings too.
    return kv.watch((changes) => {
      if (KEYS.settings in changes || KEYS.lists in changes) void load();
    });
  });

  const LEAKS: { key: LeakSetting; title: string; text: string }[] = [
    {
      key: 'blockPings',
      title: 'Block link-click pings',
      text: 'Stops the hidden request some links send to a tracking address when you click them (hyperlink auditing).',
    },
    {
      key: 'webrtcProxyOnly',
      title: 'Keep WebRTC behind your proxy',
      text: 'Stops calls and other real-time features from revealing your IP address when you use a proxy. Without a proxy, some video calls may fail to connect.',
    },
  ];

  const blockedNote = (level: LevelOfControl) =>
    level === 'controlled_by_other_extensions'
      ? 'Another extension controls this browser setting, so Velum cannot change it.'
      : 'Your browser or organisation controls this setting, so Velum cannot change it.';

  // Content toggles map onto filter lists (pop-ups, widgets and app banners are under Site tweaks).
  const ROWS = [
    { list: 'adguard-cookies', title: 'Hide cookie banners', text: 'Hides cookie consent pop-ups that are left on the page.' },
  ] as const;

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
    { id: 'system', label: 'System' },
    { id: 'light', label: 'Light' },
    { id: 'dark', label: 'Dark' },
  ];
</script>

<PageHeader title="Settings" subtitle="Sensible defaults. Change only what you need.">
  {#snippet actions()}
    <a href="#/welcome" class="rounded-xl px-3.5 py-2 text-[13px] font-medium text-muted ring-1 ring-line transition-colors ring-inset hover:bg-surface-2 hover:text-fg">
      Run setup again
    </a>
  {/snippet}
</PageHeader>

<div class="flex flex-col gap-4">
  <section class="rounded-2xl bg-surface p-6 shadow-card ring-1 ring-line ring-inset">
    <h2 class="text-[15px] font-semibold">Default protection level</h2>
    <p class="mt-0.5 mb-4 text-[13px] text-muted">Used on every site unless you choose otherwise in the popup.</p>
    <div class="max-w-xl">
      <Segmented label="Default protection level" options={PROFILES} bind:value={s.defaultProfile} onchange={(v) => save({ defaultProfile: v })} />
    </div>
    <p class="mt-2 text-[12.5px] text-subtle">{PROFILES.find((p) => p.id === s.defaultProfile)?.hint}</p>
  </section>

  <section class="divide-y divide-line rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
    <div class="flex items-center gap-4 px-6 py-4">
      <div class="flex-1">
        <div class="text-[14px] font-medium">Reject cookies automatically</div>
        <div class="text-[13px] text-muted">
          Answers cookie banners with “reject all” for you, using rules for common consent platforms. Not on Relaxed
          or paused sites; turn it off for one site under Sites or with “Fix this site”.
        </div>
      </div>
      <Toggle label="Reject cookies automatically" checked={s.autoReject} onchange={(v) => save({ autoReject: v })} />
    </div>
    {#each ROWS as row (row.list)}
      <div class="flex items-center gap-4 px-6 py-4">
        <div class="flex-1">
          <div class="text-[14px] font-medium">{row.title}</div>
          <div class="text-[13px] text-muted">{row.text}</div>
        </div>
        <Toggle label={row.title} checked={isEnabled(row.list, lists)} onchange={(v) => toggleList(row.list, v)} />
      </div>
    {/each}
  </section>

  <section class="divide-y divide-line rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
    <div class="px-6 pt-5 pb-3">
      <h2 class="text-[15px] font-semibold">Privacy</h2>
      <p class="mt-0.5 text-[13px] text-muted">Works on every site where Velum is not paused.</p>
    </div>
    <div class="flex items-center gap-4 px-6 py-4">
      <div class="flex-1">
        <div class="text-[14px] font-medium">Clean links</div>
        <div class="text-[13px] text-muted">
          Removes tracking tags such as <code>utm_source</code>, <code>fbclid</code> and <code>gclid</code> from
          addresses before the page loads.
        </div>
      </div>
      <Toggle label="Clean links" checked={s.cleanLinks} onchange={(v) => save({ cleanLinks: v })} />
    </div>
    <div class="flex items-center gap-4 px-6 py-4">
      <div class="flex-1">
        <div class="text-[14px] font-medium">Skip tracking redirects</div>
        <div class="text-[13px] text-muted">
          Links from search results and social networks that pass through a click-logging redirect, and AMP
          pages, open the destination directly.
        </div>
      </div>
      <Toggle label="Skip tracking redirects" checked={s.unwrapLinks} onchange={(v) => save({ unwrapLinks: v })} />
    </div>
    <div class="flex items-center gap-4 px-6 py-4">
      <div class="flex-1">
        <div class="text-[14px] font-medium">Send Global Privacy Control</div>
        <div class="text-[13px] text-muted">
          Tells sites you do not want your data sold or shared. In some places, such as California, sites must
          honour it.
        </div>
      </div>
      <Toggle label="Send Global Privacy Control" checked={s.gpc} onchange={(v) => save({ gpc: v })} />
    </div>
  </section>

  <section class="divide-y divide-line rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
    <div class="px-6 pt-5 pb-3">
      <h2 class="text-[15px] font-semibold">Leak protection</h2>
      <p class="mt-0.5 text-[13px] text-muted">Browser settings that apply everywhere, including paused sites.</p>
    </div>
    {#each LEAKS as row (row.key)}
      <div class="flex items-center gap-4 px-6 py-4">
        <div class="flex-1">
          <div class="text-[14px] font-medium">{row.title}</div>
          <div class="text-[13px] text-muted">{row.text}</div>
          {#if s[row.key] && leakBlocked[row.key]}
            <div class="mt-1 text-[12.5px] text-warn">{blockedNote(leakBlocked[row.key]!)}</div>
          {/if}
        </div>
        <Toggle label={row.title} checked={s[row.key]} onchange={(v) => save({ [row.key]: v })} />
      </div>
    {/each}
  </section>

  <section class="divide-y divide-line rounded-2xl bg-surface shadow-card ring-1 ring-line ring-inset">
    <div class="flex items-center gap-4 px-6 py-4">
      <div class="flex-1">
        <div class="text-[14px] font-medium">Update filters between releases</div>
        <div class="text-[13px] text-muted">
          Checks once a day for signed list updates and applies them only after the signature checks out. The
          download carries no identifiers. Off: lists change only with new versions of Velum.
        </div>
      </div>
      <Toggle label="Update filters between releases" checked={s.filterUpdates} onchange={(v) => save({ filterUpdates: v })} />
    </div>
    <div class="flex items-center gap-4 px-6 py-4">
      <div class="flex-1">
        <div class="text-[14px] font-medium">Suggest a fix when a page looks broken</div>
        <div class="text-[13px] text-muted">
          When you reload a page several times, or its scripts fail after Velum blocked some of its requests, the
          popup suggests “Fix this site”. Worked out on this device and forgotten when the tab closes.
        </div>
      </div>
      <Toggle label="Suggest a fix when a page looks broken" checked={s.breakageHint} onchange={(v) => save({ breakageHint: v })} />
    </div>
    <div class="flex items-center gap-4 px-6 py-4">
      <div class="flex-1">
        <div class="text-[14px] font-medium">Keep a privacy report</div>
        <div class="text-[13px] text-muted">
          Counts which companies’ trackers Velum blocked, and on how many sites, for the
          <a href="#/insights" class="text-brand hover:underline">Privacy report</a>. Kept on this device for five
          weeks, without the names of the sites you visit. Off: nothing is counted and the report is deleted.
        </div>
      </div>
      <Toggle label="Keep a privacy report" checked={s.privacyReport} onchange={(v) => save({ privacyReport: v })} />
    </div>
    <div class="flex items-center gap-4 px-6 py-4">
      <div class="flex-1">
        <div class="text-[14px] font-medium">Show count on toolbar icon</div>
        <div class="text-[13px] text-muted">Number of requests blocked on the current page.</div>
      </div>
      <Toggle label="Show count on toolbar icon" checked={s.showBadgeCount} onchange={(v) => save({ showBadgeCount: v })} />
    </div>
  </section>

  <BackupSync />

  <section class="rounded-2xl bg-surface p-6 shadow-card ring-1 ring-line ring-inset">
    <h2 class="text-[15px] font-semibold">Appearance</h2>
    <p class="mt-0.5 mb-4 text-[13px] text-muted">Follows your system by default.</p>
    <div class="max-w-xs">
      <Segmented label="Theme" options={THEMES} bind:value={s.theme} onchange={(v) => save({ theme: v })} />
    </div>
  </section>

  <section class="rounded-2xl bg-surface p-6 shadow-card ring-1 ring-line ring-inset" id="language">
    <h2 class="text-[15px] font-semibold">{t('settings_language')}</h2>
    <p class="mt-0.5 mb-4 text-[13px] text-muted">{t('settings_language_text')}</p>
    <div class="max-w-sm">
      <!-- Velum's pages reload in the new language (App.svelte watches the setting). -->
      <Segmented label={t('settings_language')} options={LANGUAGES} bind:value={s.language} onchange={(v) => save({ language: v })} />
    </div>
  </section>
</div>
