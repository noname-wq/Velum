# Architecture

How Velum's parts connect at build time and at runtime. `CLAUDE.md` lists the rules and the
file layout; this document explains the flows between files and where to add new features.
Keep it current with each milestone, like the other docs.

## 1. Two halves: build time and runtime

```
src/lists/catalog.ts ──► scripts/build-lists.ts ──► public/{rulesets,sources,cosmetic,scriptlets,redirects,threats,popups,skips,html,modifiers,tweaks}/
src/lists/tweaks.ts ──┘
                              │                     src/lists/generated/index.json (CompiledIndex, buildId)
                              ▼
                         wxt.config.ts ──► manifest (rule_resources, permissions, web-accessible pages)
```

- **Build time** (Node): downloads lists, preprocesses them (`src/lists/preprocess.ts`), splits them into
  network, cosmetic, scriptlet and HTML filters (`scripts/lib/split.ts`), converts network filters to DNR with
  `@adguard/dnr-converter`, merges host rules (`scripts/lib/optimize.ts`), and writes the generated files.
  Lists compile one by one, so what one list says about others is worked out before: scriptlet and site
  exceptions, and `$badfilter` (`scripts/lib/badfilter.ts`), which takes the filters it names out of every list.
  Only lists that are on by default cancel filters of others. `src/lists/network-options.ts` tells filters apart
  whatever their spelling (`filterKey`) and rewrites uBlock Origin's options the converter does not know
  (`converterFilter`: `from=`, `reason=`), for the user's filters too.
  The build id is a hash of every generated file; filter updates are keyed by it. `public/html/`
  and `public/modifiers/` (section 5b) are left out of Chromium builds by the `build:publicAssets` hook.
- **Reproducible:** the same downloads compile to the same files. Downloads are cached in `.cache/lists`
  with their fetch times in `fetched.json`; `builtAt` is the newest fetch time, not the time of the run.
  Tailwind reads only `entrypoints/` and `src/` (`source(none)` in `src/ui/app.css`). The Firefox sources
  zip carries `.cache/lists`, so `npm run build:firefox:offline` in it rebuilds the package file for file
  (`store/firefox-review-notes.md`). Scriptlet registration ids embed the version and the build id.
- **Runtime** never parses list text from the catalogue. It reads the generated JSON, CSS and JS through
  `fetch(runtime.getURL(...))` and caches them per module. `COMPILED` (`src/lists/compiled.ts`) is the
  index of what this build contains.
- Code shared by both halves lives in `src/` (for example `generic.ts`, `procedural.ts`, `threats-core.ts`,
  `updates-core.ts`, `scriptlet-calls.ts`, `src/lists/syntax.ts`) and must stay free of Node-only APIs.

**Scriptlet calls** (`src/engine/scriptlet-calls.ts`). The library (`@adguard/scriptlets`) takes arguments by
position, uBlock Origin's lists also use names (`propsToMatch`, `excludes`) and scriptlets the library knows
under other names. `resolveCall` is the only place that turns a filter's call into the one that runs, for the
list compiler, the user's filters, their exceptions and the validator of filter updates. It returns null for a
form it cannot carry over exactly; the filter is then skipped and counted. AdGuard's own lists use the same `+js()` syntax with positional arguments, which pass unchanged. Whether a list may use a scriptlet
(`isTrustedOnly`) is decided on the resolved name. Scriptlets the library lacks are Velum's own
(`scripts/scriptlets/velum*.js`), embedded as file text like the library's. `velumEditObject.js` reads uBlock
Origin's JSONPath queries in full for the calls the library lacks or misreads; those that intercept a function of
the page share `scripts/scriptlets/lib/proxyApply.js`. Two forms stay out on purpose because they carry code as
text: `=call(…)` in a query and HTML with scripts in it (`trusted-create-html`). Filter updates bring calls that
are already resolved, so a scriptlet that can do more under a `trusted-` name checks the name it is called by.

**Filters for the frames inside a site** (`example.com>>##+js(…)`). As in uBlock Origin, the filter runs in every
frame of a page of that site, however deep and whatever its own address, but not in the page itself. Only the page in
the address bar counts, not the frames in between. Plain hosts and `~host` in the same filter go by the frame's own
host, `name.*>>` works, and so do exceptions (`example.com>>#@#+js(…)`). The compiler writes these calls as data to
`public/scriptlets/<rulesetId>.frames.json`, a `ScriptletTable` whose host keys end in `>>` (`FRAMES_SUFFIX`); the
number of calls is `frameScriptlets` in the index. No other kind of filter may use the form: the compiler counts such
a filter as invalid, and My filters explains it (`lint_frames_scriptlets_only`).

## 2. Runtime contexts

| Context | Entry | Role |
| --- | --- | --- |
| Background (service worker; Firefox: persistent background page) | `entrypoints/background.ts` | Owns every network rule (through `net()`: the browser's DNR on Chromium, Velum's `webRequest` engine on Firefox, section 5a), content-script registration and injection. Keep it light: no heavy dependencies. |
| Popup | `entrypoints/popup/` | Per-site controls, counters, “Fix this site”, zapper launch. Must open fast. |
| Dashboard | `entrypoints/dashboard/` | Pages under `pages/` (Welcome, Report, Overview, Privacy report (`Insights.svelte`), Lists, Site tweaks, Sites, My filters, Request log, Settings with `BackupSync.svelte`; `#/settings?section=backup` scrolls to a part). `#/welcome` is first-run setup, opened by `onInstalled`; it writes `lists` (`setListsEnabled`) and `settings` on “Finish”. `#/report?…` is the report to list maintainers (section 7b); neither is in the sidebar. Hash routes `#/<route>?<params>` in `App.svelte`, sections in `routes.ts`. The command palette (Ctrl+K, `CommandPalette.svelte`) builds its commands in `commands.ts` from a storage snapshot, ranks them with `src/ui/palette.ts` and runs them through the same storage helpers as the pages, which therefore watch storage. Compiles the user's filters (dynamic import of `user-filters-compile.ts`). |
| DevTools | `entrypoints/devtools/`, `entrypoints/devtools-panel/` | Chromium and Firefox. The DevTools page adds the “Velum” panel; the panel shows the request log of `devtools.inspectedWindow.tabId` with the dashboard's view (`src/ui/request-log/RequestLogView.svelte`, `inspected` mode: no tab picker, “Reload page” while the tab has no log) and follows the DevTools theme. On Chromium it reads the same `storage.session` keys as the dashboard. Firefox gives DevTools pages only content-script APIs (no `tabs`, `storage.session` or `scripting`), so there the panel calls `useLogRelay()` and reads the open tabs, the log and page activity through the background (`log:*` messages, `request-log-relay.ts`) and hears about changes over the `velum:log-watch` port; rule details (`describeRule`) still come from `storage.local` and the bundled source files, which DevTools pages can read. Stores nothing. |
| Content scripts | `generic.ts`, `procedural.ts`, `auto-reject.ts`, `zapper.ts`, `activity.ts`, `gpc.ts`, `breakage-probe.ts` + `breakage-relay.ts`, `autoplay.ts` | Registered or injected by the background. See `CLAUDE.md` for which runs when. |
| Extension pages | `warning/`, `unwrap/` | Targets of DNR redirects; web-accessible with `use_dynamic_url`. |
| Offscreen document | `entrypoints/offscreen/` | Hidden page that compiles subscriptions for the background, opened for one batch and closed: an offscreen document on Chromium, a frame of the background page on Firefox. |

**Interface language.** Texts are in `public/_locales/<folder>/messages.json` (also the manifest's
`__MSG_extName__` / `__MSG_extDescription__`), one folder per entry of `LOCALES` in `src/i18n` (`pt-BR` is
`pt_BR`, `zh-CN` is `zh_CN`, the names browsers know). `src/i18n` picks the locale (`settings.language`, else the
browser's languages, else English): `localeFor` serves every region of a language with its one translation,
except Traditional Chinese, which does not get Simplified. It fetches the locale's file and English as a fallback, and answers `t` / `tp`
synchronously; the popup, dashboard, DevTools panel, warning and unwrap pages await `initI18n` before
rendering (static pages fill `data-i18n` elements). The dashboard reloads when the setting changes. The
zapper cannot read extension files from the page, so `startZapper` sets its `zapper_*` messages in its
isolated world before injecting it. The clipboard notice runs in the page's world, where no setting can be
read, so its texts are compiled into the scriptlet and follow the browser's language. Text with markup around a value (a link, `<code>`) uses the
`Message` component (`src/ui/components/Message.svelte`), which fills `{name}` slots with snippets; messages
never carry HTML. Module-level tables that hold labels (`NAV`, the profiles) read them through getters,
because modules load before `initI18n` has run. Reports to list maintainers stay in English, the
trackers' language, whatever the interface language.

Engine texts follow two patterns. The list catalogue and the site tweaks keep their English in
`catalog.ts` / `tweaks.ts` (the list compiler, reports and the palette's extra keywords read it); the UI
shows them through `src/lists/texts.ts`, which looks up `list_<id>_name` / `_desc`, `tweak_<id>_title` /
`_desc`, `tweakgroup_<id>` and `report_note_<owner>` and keeps proper names (EasyList) as written; the
tests check that the English messages match the catalogue. Errors and lint problems are kept by key:
engine code throws `TextError(key, vars)` (backup and snapshot validation, subscriptions, sync), and lint
problems carry `text` beside `message`. Where they are stored, by the background or the offscreen
document, which load no messages (`StoredSource.errorText`, `SyncState.errorText`, `Problem.text`), the
key travels with the English text, and the dashboard shows `showText` / `errorMessage` in the language of
the moment. The DNR converter's own messages and filter update errors stay in English. The list build
loads the English messages so tweak problems fail the build readably.

UI code reads state through `src/platform/ext.ts` (`kv`), which falls back to `localStorage` and demo data
outside the extension, so `npm run screenshots` and the design preview work without a browser profile.

## 3. State

**`storage.local`** (persistent; `kv.watch` in the background reacts to changes):

| Key | Shape | Written by | Read by |
| --- | --- | --- | --- |
| `settings` | `GlobalSettings` (incl. `tweaks`: filter and script tweaks that are on; `language`: `auto` or a locale of `LOCALES`; `clipboardGuard`, `contextMenu`; `levelAllow`: hosts no level blocks) | dashboard, popup | everything |
| `sites` | `Record<host, SiteSettings>` | popup, dashboard, zapper, Fix this site | background, scopes |
| `lists` | list-enabled overrides | dashboard | `rulesets.ts` |
| `stats` | lifetime counters | background | Overview |
| `insights` | `Insights` (salt, start, per-day blocked domains with request counts and site hashes) | `insights.ts` (background) | Privacy report |
| `engine` | `EngineStatus` (enabled rulesets, budget) | `syncRulesets` | background, dashboard |
| `filterUpdate`, `filterUpdateRules`, `filterUpdateStatus` | verified update, rule origins, status | `updates.ts` | engine modules via `updates-data.ts` |
| `userFilters` | My filters text and subscription settings | dashboard | background, `user-filters-data.ts` |
| `userFilterData:<sourceId>` | one compiled source (`user-mine`, subscriptions); My filters with a lower `syntax` than `USER_SYNTAX` are compiled again | dashboard, background (offscreen results) | engine modules via `user-filters-data.ts` |
| `userFilterRules`, `userFilterStatus` | dynamic rule origins, budget status | `user-filters.ts` | request log, dashboard |
| `syncState` | `SyncState` (on/off, hashes last synced, time, error) | `sync.ts` (background) | Settings |
| `managedSources` | source ids of the managed subscriptions last seen (`pruneManagedSources`) | `user-filters.ts` (background) | `user-filters.ts` |
| `webRequestRules` | Firefox only: the dynamic rules (`updateDynamicRules`) | `webrequest.ts` | `webrequest.ts` |
| `webRequestState` | Firefox only: enabled static rulesets and their switched-off rule ids (`updateStaticRules`) | `webrequest.ts` | `webrequest.ts` |

A change to `settings`, `sites`, `lists`, `filterUpdate`, `userFilters` or any `userFilterData:*` triggers
`syncEngine` in the background. Write a source's data and the settings in one `storage.local.set`.

**`storage.managed`** (read-only, set by an organisation through browser policies; empty on Firefox for
Android and in the design preview): the `Policy` of `src/storage/managed-core.ts`. It is never copied
into `storage.local`; section 4 explains how it is laid over the user's choices.

**`storage.sync`** (only while sync is on): `velum:meta` (`SyncMeta`: hash, chunk count, time) and
`velum:<n>`, the gzip + base64 chunks of the snapshot's canonical JSON. Written only by the background.

**`storage.session`** (memory only): `log:<tabId>` (request log), `fix:<tabId>` (Fix this site state), `fixTabs` (tabs where it runs),
`nav:<tabId>` (Firefox: per-page counter window), `logLeaving` (Chromium: blocks of pages just left that wait for
their rule), `matchReads` (Chromium: recent `getMatchedRules` calls), `engineStarted` (the engine was synced since
the extension started), `hint:<tabId>` (breakage hint signals: host, recent reloads, script
error counts, dismissal), `consent:<tabId>` (cookie banners of the page: rule, outcome, frame), `pauses` (temporary pauses per host: kind, end time or tab), `webRequestSession` (Firefox only: the session rules),
`html:<tabId>` (Firefox only: what HTML and `$replace` filters changed in the tab's pages).

**Parent sites** (`src/storage/site-state.ts`). `sites` is keyed by host, and the rules and scopes made from an
entry cover the host's subdomains. `siteState(sites, defaultProfile, hostname)` reads what applies to a page the
way the engine does: paused or not, the level, the auto-reject switch, and which host each comes from. The
popup shows that host and changes the setting there (`pauseSite`, `resumeSite`, `setSiteProfile`,
`setSiteAutoReject`); there are no per-subdomain overrides of a parent. A policy for a site holds on its
subdomains too (`effectiveSites` drops the user's own values there). `SiteSettings.hide` is the exception:
exact host only.

**Private windows** (`src/engine/private-tabs.ts`). Where the user allows Velum there, nothing about them may
reach `storage.local`: `TabLog.private` marks the logs of private tabs, and neither `countBlocks` (lifetime
`stats`) nor `takeBlocks` (privacy report) takes from them. A tab that is already gone counts as private.
`storage.session` is memory only and works as elsewhere. New code that writes to `storage.local` because of
what a page did must ask `isPrivateTab` first.

## 4. Background flows

### Engine sync (`syncEngine`, serialised by `enqueue`)
Runs on install and update, when settings change, and once per start of the extension (`syncOnStart` in
`start.ts`): switching the extension back on fires no event, yet drops the session-scoped scriptlet
registrations.

1. `syncRulesets()` enables static rulesets within the rule budget and writes `engine`.
2. `currentUpdate()` loads the filter update for this build (or drops it).
3. In parallel: update rules, user-filter rules, threat rules, paused sites, per-site exceptions, levels,
   privacy rules, GPC script, leak settings, badge.
4. `scheduleContentScripts()` runs in its **own coalesced queue**, because registering content scripts
   takes seconds: generic cosmetics (`syncGenericCosmetics`), scriptlets (`syncScriptlets`) and script
   tweaks (`syncTweakScripts`).

### Navigation commit (`webNavigation.onCommitted`)
For each frame: compute `pageScopes`, then inject the scriptlet calls that come as data (`injectScriptletCalls`), the
user's zapper rules (top frame), cookie auto-reject (when in scope), the user's hiding (`injectUserCosmetics`), entity
scriptlets, site-specific CSS (`insertCSS`, USER origin) and procedural
selectors. Cookie-notice lists are held back until `autoReject:settled`.

**Scriptlet calls that come as data** are those of the user's filters, of sites a filter update changed, and of
`host>>` filters (`injectedScriptletCalls` in `scriptlets.ts`).
- `scriptletFrame` (`host-patterns.ts`) says how scriptlets see a frame: the host it goes by, the site of its page (read
  from the frame tree, `webNavigation.getAllFrames`) and whether it has an address of its own. A frame without one
  (`about:blank`, `srcdoc`) goes by the nearest frame around it that has, and gets only `host>>` calls. A frame gets
  nothing where its own host is out of scope, and no `host>>` calls where its page's site is.
- `scriptlet-runner.ts` brings the calls and the code together. The background sends both to the frame at once, since
  waiting for one before the other would cost a round trip while the page's first scripts run: the calls (`handOver`)
  and the packaged implementations (`scriptlets/lib/<fn>.js`), followed by `scriptlets/lib/run.js`. Whichever arrives second runs
  the calls and deletes the global they meet in. This works for one hand-over per document, so every call for a frame
  goes through one `injectScriptletCalls`.
- Firefox before 153 has no document ids, so a frame that moved on in the meantime would get the calls of the document
  before. A page may create an empty frame and point it at an excepted or paused host at once: `isStillThere` checks
  the frame's host right before injecting.
- `host>>` calls are not registered as content scripts. A match pattern knows nothing of the page around a frame, so they
  would have to be registered on every site (about 300 KB to parse in each frame), and registering them only while a listed
  site is open would also reach its frames' hosts in other tabs, paused sites included.

### Quick actions (`src/engine/quick-actions.ts`)
Keyboard shortcuts (`commands` in the manifest: `_execute_action`, `zap`, `pause`, `log`) and the right-click
menu (`contextMenus`, while `settings.contextMenu` is on) do what the popup does for the current page. They go
through the same helpers (`injectZapper`, `pauseSite` / `resumeSite`, `siteState`) and respect the same locks. The
menu's titles are set by the background in Velum's language and again when it changes; the shortcuts' names on
the browser's own page follow the browser. Settings lists the keys in effect (`shortcuts-client.ts`) and opens
the browser's page to change them. Firefox for Android has neither API.

### Clipboard protection
`prevent-clipboard-write` filters of “uBlock filters” compile to Velum's own scriptlet
(`scripts/scriptlets/velumPreventClipboardWrite.js`), which shows Velum's notice instead of the list's text.
`settings.clipboardGuard` off leaves its files unregistered (`isClipboardGuard` in `scriptlets.ts`) and drops the
calls a filter update brings for a site (`isClipboardGuardCall`). The filter for every site and its exceptions
change only with a release, so they always belong together. It follows
the scriptlet scope and is not listed under “On this page”, since it runs on nearly every site.

### Lazy generic hiding
`generic.js` sends `generic:keys` batches (classes and ids seen); the background answers with `insertCSS`
of the selectors filed under those keys (`lazyGenericSelectors`).

### Redirectors that the lists name (`url-skip-core.ts`, `url-skip.ts`)
`$urlskip` filters say where in a tracking redirector's address its destination is (`$urlskip=?url -base64`).
The compiler keeps them in `public/skips/<rulesetId>.json` as a condition and steps (`scripts/lib/url-skips.ts`).
There are more of them than Chromium's budget for regular-expression rules allows, and only such a rule can hand an
address to `unwrap.html`. So a match takes two rules, both before any request is made: the filter's own rule puts
`velum-skip-<rulesetId>` into the address as a user name, and rule 30999 sends every address marked so to
`unwrap.html#<rulesetId>:<url>`. The page finds the destination with that list's filters. When there is none, it asks
the background to let the address through (`unwrap:proceed` with `rulesetId`) and opens it, without a stop. These
rules sit at `USER_PRIORITY - 3` and `- 2`, so a let-through never lifts the malicious-site warning at `- 1`.
They follow the lists that are on and `settings.unwrapLinks`, cover pages opened with GET only, and change with
releases, not with filter updates.

### Tabs that pages open (`popups-core.ts`, `popups.ts`)
`$popup` filters are never DNR rules, because a rule cannot tell a new tab from a link followed in place. Both
compilers take them out of the network filters (`splitPopup`; the other types of a mixed filter stay), convert
them on their own as frame filters and keep them in `public/popups/<rulesetId>.json` or `CompiledFilters.popups`.
Filter updates change them between releases (section 8).
Page exceptions (`@@||site^$document`) join them.

The background watches a tab from `webNavigation.onCreatedNavigationTarget` for up to 10 seconds. Until a page has
loaded in it, every address it requests is checked (`webRequest.onBeforeRequest`; the two events come in either
order); after that, only where the page goes before the user has touched it (`navigator.userActivation`). `matchPopup`
decides across lists as DNR would, for the opener's page and the frame that opened the tab. The tab stays when
`keptByUser` says so (paused opener or target, `SiteSettings.allow`, a “Fix this site” test in the opener's tab) or
when it is a link the user clicked (the opener's focused or hovered link, asked only after a match). Otherwise it is
closed; its first request may already have left. `logPopup` writes it into the opener's log with `RuleRef.popup`, so
“Fix this site” suspects its host. Nothing is stored. It applies at every level.

### Temporary pauses (`src/storage/pauses.ts`, `src/engine/pauses.ts`)
`pauseSite` writes `pauses` (`storage.session`), and `getSites` lays them over the stored sites as `enabled: false`,
below the policy. Nothing is written to `sites`, so sync and backups never carry them. `kv.watch` reports a change
of `pauses` as a change of `sites`, which syncs the engine. The background ends them: timed ones with the alarm
`velum-pause-end`, the others when their tab closes. Pausing or resuming a site with `updateSite` ends its temporary pause.

### Scopes (`src/engine/scopes.ts`)
`pageScopes(sites, settings)` returns `HostScope`s for cosmetics, scriptlets and auto-reject: above Relaxed,
minus paused sites, per-site switches, site exceptions in the user's filters (`$elemhide`, `$jsinject`,
`host#@#+js()`) and running Fix this site tests. `consentHiding` is the cosmetic scope minus sites where
auto-reject is switched off: `hidingLists` leaves the cookie-notice lists out there, so a banner Velum does not
answer stays visible for the user. Like auto-reject, it goes by the site in the address bar. **Injection and page activity must
both use it**; never compute a scope ad hoc.

### Backup and sync (`src/storage/backup*.ts`, `sync.ts`)
A `Snapshot` (`backup-core.ts`) is the user's choices only: `settings`, `sites`, `lists`, `userFilters`
(text and subscription addresses, never compiled data). Backup files and synced data both pass
`validateSnapshot` before `applySnapshot` (`backup.ts`) replaces the four keys in one `storage.local.set`,
dropping compiled data of sources that changed (the dashboard compiles My filters during an import;
subscriptions follow the usual stale-jobs path).

- **Backup:** the dashboard builds the file (`createBackup`: plain, or AES-GCM with a PBKDF2 key and the
  header as associated data) and reads it back (`readBackupFile`, `openBackup`).
- **Import from uBlock Origin** (`ublock-import-core.ts`, `UblockImport.svelte`): `readUblockBackup` checks the
  file and takes what Velum can use; `planUblockImport` merges it into the current snapshot and lists what is
  new for the preview. It only adds, and the same file adds nothing twice. The plan is made anew when the user
  confirms, then applied like a backup (`importSnapshot`). `LIST_KEYS` maps uBlock Origin's list keys to the
  catalogue. Filters it did not apply (own filters off, untrusted `trusted-*` scriptlets) come in as comments.
- **Sync:** `startSync` in the background pushes a few seconds after a change to the four keys and
  pulls on `storage.onChanged` (area `sync`). `syncState` records the local and remote hashes last
  synced, so a pull is never pushed back and a push is never pulled; a push is recorded only once the account
  holds it (`pending` until then), so a failed one is retried. An incomplete set of chunks (sync delivers
  items one by one) is neither applied nor overwritten until the rest arrives, or until it has been
  incomplete for `SYNC_ARRIVAL_MS` (`waiting`). Both run in the engine queue. Add a
  synced setting by extending `GlobalSettings` (it is covered) or `Snapshot` and `validateSnapshot`.

### Managed configuration (`src/storage/managed*.ts`)
An organisation's policy arrives through `storage.managed`: Chromium takes it from
`3rdparty.extensions.<id>` and checks it against `public/managed-schema.json` (the manifest's
`storage.managed_schema`); Firefox takes `3rdparty.Extensions["velum@velum.dev"]` from `policies.json`
at start-up. `readPolicy` (`managed.ts`) reads it once per context, checks it with `validatePolicy`
(`managed-core.ts`: each setting, list, site and subscription whole or ignored, ignored entries kept as
`problems` for Settings) and keeps it until `storage.onChanged` reports area `managed`.

- **Read-time merge.** `getSettings`, `getSites`, `getListOverrides` and `getUserFilters` return the
  user's stored values with the policy laid over them (`effective*`), so the background, the content
  script scopes and every page see the same result. Writers, backups and sync use the `getStored*`
  variants, so a policy never overwrites the user's choices or leaves the device, and removing it
  restores them. A restored or synced snapshot replaces only the user's values; locked ones still win.
- **Locks.** `settingLocked`, `listLocked` and `siteLocked` tell the interface what to disable; the
  shared `ManagedNote` component says “Set by your organisation”. Palette commands carry `locked`.
- **Changes.** `kv.watch` reports a policy change as a change of `settings`, `sites`, `lists`,
  `userFilters` and `managed`, so the background syncs the engine and pages reload their state.
  `user-filters-data.ts` drops its cached view, `sync.ts` catches up if sync became allowed, and
  `pruneManagedSources` deletes compiled data of managed subscriptions the policy no longer lists.
- **Managed subscriptions** have stable ids (`m` + FNV-1a hash of the address, `managedSubscriptionId`),
  carry `managed: true` (never stored) and compile like the user's own subscriptions, as untrusted.
  Without `allowCustomFilters` the user's My filters and subscriptions are left out of the view.
- **Sync** without `allowSync` neither pushes nor pulls and refuses `sync:enable`; the account's data
  is left alone, so a policy that allows sync again just resumes.

## 5. Network rules (DNR)

- Static rulesets: one per compiled list, id `<category>-<listId>`; the prefix drives counter categories
  (`categories.ts`).
- Dynamic and session rule ids and priorities are listed in `CLAUDE.md` and at the top of `dnr.ts`. When
  adding a rule family, reserve an id range there, add an `is…Rule` helper, and name it in
  `describeRule` (`request-log-client.ts`).
- Priorities: `USER_PRIORITY` (pause, exceptions, tests) > `USER_PRIORITY - 1` (levels, privacy, warnings)
  > list rules (including `$important`).
- Level rules (`levels-core.ts`, applied by `syncLevels`): per level a default third-party block, a block
  for loopback pages (`localhost`, `127.0.0.1`..`127.0.0.255`, `[::1]`) that spares loopback requests, and
  one block per site with level exceptions of its own (`SiteSettings.levelAllow`, inherited by subdomain
  sites; ids 100..999). Exceptions are `excludedRequestDomains` (everywhere: `GlobalSettings.levelAllow`),
  never `allow` rules, so they lift only the level block and the lists still apply. `CHECK_DOMAINS`
  (`challenges.cloudflare.com`) is such an exception on every level rule: Cloudflare's check runs in a
  third-party frame and script, and a site behind it never opens without them. `levelOfRule` names the
  level of any of these ids (request log, Fix this site, counters). The popup lists the page's level blocks
  (`pageLevelBlocks`, from the request log); the popup, the request log and Sites write exceptions through
  `levels-client.ts`. A policy's `levelAllow` (top level and per site) is added to the user's and locked
  (`levelAllowLocked`).

## 5a. Firefox: the blocking `webRequest` engine

Firefox builds have no `declarativeNetRequest`; `net()` (`src/engine/net.ts`) hands every background
module Velum's own implementation of the DNR calls it uses instead (`webRequestNet` in `webrequest.ts`).
Rule builders, id ranges and priorities are shared, so a feature written for Chromium works on Firefox
as long as `webrequest-core.ts` knows its rule shape.

```
rulesets/<id>.json ─┐                       ┌─ onBeforeRequest   → cancel / redirectUrl (block, redirect,
dynamic rules ──────┼─► RuleIndex (core) ───┤                       upgradeScheme), frame allowAllRequests
session rules ──────┘   decide()            ├─ onBeforeSendHeaders → modifyHeaders (request)
                                            └─ onHeadersReceived  → response-header rules, modifyHeaders (response)
```

- **Index.** Each rule is filed once: under its `requestDomains`, the host of a `||host^` filter, the
  rarest bounded token of its URL filter, its `initiatorDomains`, or per resource type. A request looks up
  its host suffixes, URL tokens and initiator suffixes, then checks the full condition. Static rulesets
  form one index, rebuilt when lists or switched-off rules change; dynamic and session rules have their own.
- **Semantics** follow Chromium: the highest priority wins; ties allow > allowAllRequests > block >
  upgradeScheme > redirect; a rule without resource types skips pages; `allowAllRequests` matched by a page
  or frame request counts, at its priority, for that document and its child frames (`FrameAllowances`,
  keyed by tab and frame, reset by a new top-level page); `modifyHeaders` rules above the highest matching
  allow apply when the request goes ahead; a redirect to the same address is ignored; requests from
  extension pages and the background are left alone.
- **State.** Enabled rulesets and switched-off rule ids persist in `webRequestState`, dynamic rules in
  `webRequestRules`, session rules in `webRequestSession`. Matched rules stay in memory per tab
  (`getMatchedRules`, capped at `MATCHES_PER_TAB`), which feeds the request log, the counters, the
  badge (`setExtensionActionOptions` is emulated per tab) and Fix this site.
- **Start-up.** The background adds the listeners before anything else; requests that arrive before the
  rules are loaded wait for them (blocking listeners may answer with a promise), and Firefox holds back
  requests at browser start until the listeners are in place.
- **CNAME uncloaking** (`dns` permission, `settings.uncloakCname`, on by default). A subresource or frame
  request that goes ahead without an exception is looked up with `dns.resolve(host, ['canonical_name'])`;
  when the canonical name belongs to another site (`cloakedBy`), it is checked again as
  `scheme://<canonical name>/` (origin only, party worked out for that host) and only a `block` decision
  counts (`uncloakedBlock`). Pages, requests an allow or `allowAllRequests` rule let through (so paused
  sites, exceptions and Fix this site tests), IP addresses and requests that go through a proxy (a lookup
  would bypass it) are left alone. Canonical names are cached in memory (10 minutes, 1 minute for failures,
  4,096 hosts); requests wait for a lookup at most 2 s. The match is recorded with its `cname`, which
  `getMatchedRules` passes on: the request log checks the rule against the canonical host and shows it
  (`RuleRef.cname`, “Real host”), and the privacy report files the block under that host.
- **Pages** never call `net()`: the engine registers itself in the background (`useWebRequestEngine`), so
  the popup does not bundle it, and the popup's counters come from the background (`page:counts`).

| Feature | Chromium (DNR) | Firefox (webRequest engine) |
| --- | --- | --- |
| Static lists | Within the static-rule budget (`planRulesets`) | Every list the user picks (`EngineStatus.unlimited`) |
| Response-header rules (`$header=`) | Applied by the browser | Applied at `onHeadersReceived` |
| Filter updates (`updateStaticRules`), the user's filters, pauses, exceptions, levels, privacy and warning rules, session rules | Browser | Engine, same ids and priorities |
| `$third-party` (`domainType`) | Public Suffix List | The same list, bundled (`siteOf` after `usePublicSuffixes()`) |
| Request log attribution | Paced `getMatchedRules` reads paired by time and condition | The same pairing over the engine's own matches |
| HTML filters (`##^`) | Not possible (no API to change a response) | `webRequest.filterResponseData` (section 5b) |
| `$replace`, `$redirect-rule`, `$cname` | Not possible (the first needs the response, the second the decision on a request, the third DNS) | `modifiers.ts` (section 5b) |
| Trackers behind CNAME records | Not possible (no DNS API) | Uncloaked through the `dns` API |
| DevTools panel | Reads `storage.session` and runs `scripting` itself | Reads the log, the open tabs and page activity through the background (`log:*` messages, `velum:log-watch` port; DevTools pages get only content-script APIs) |

**Firefox for Android** runs the same Firefox build (`browser_specific_settings.gecko_android`).
`isAndroid` (`src/platform/ext.ts`, from the user agent) is the only switch: pages call `markMobile()`
before mounting, which sets `<html data-mobile>` for the `mobile:` style variant (`src/ui/app.css`; the
popup fills the screen), and sync is off (`canSync`, and the background never starts it) because
Firefox for Android keeps `storage.sync` on the device. Android has no `devtools` API, so the DevTools
page is simply never opened. Layouts that must fit a phone use Tailwind's width breakpoints (`sm:`,
`md:`, `lg:`), not `mobile:`, so narrow desktop windows and the DevTools panel benefit too: the
dashboard's sidebar becomes a bar with a sections menu below `md`, and the request log drops its
secondary columns below `sm` (they stay in the expanded row).

`tests/webrequest.test.ts` covers the core; `npm run test:e2e:firefox` loads the build into a real Firefox
through WebDriver BiDi (Playwright's Firefox cannot load extensions), with a local proxy standing in for
every host. `tests/e2e-firefox/all.mjs` runs its parts side by side, each with a Firefox of its own
(`firefox.mjs` launches it): `html-filters.mjs` and `modifiers.mjs` (section 5b), `frame-scriptlets.mjs` (`host>>` filters), `private-windows.mjs` and `run.mjs`, which checks blocking, redirects, frames, clean links, GPC, pauses, levels, list switches, the
warning page, counters and the request log. CNAME uncloaking is checked with hosts that bypass the proxy
and get their addresses and canonical names from Firefox's DNS override (`nsINativeDNSResolverOverride`). It also opens the real DevTools toolbox from the browser
chrome (system access, `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS`), reads the Velum panel through accessibility and
checks the log, live updates, “On this page”, “Open in dashboard” and that content scripts are refused.
The managed-policy checks need unprivileged user namespaces (an overlay on `/etc`): without them they are
skipped locally and fail the run in CI.

## 5b. Firefox: HTML filters and modifiers

`example.com##^script:has-text(adblock)` takes elements out of a page before the browser reads it, and
`##^responseheader(name)` a response header of the document. The compiler writes them to
`public/html/<rulesetId>.json` (`scripts/lib/html.ts`), the user's own are in `CompiledFilters.html`.

`webrequest.ts` hands every document response to `html-filter.ts` (`useDocumentStage`) after its own rules. On a
site with filters in scope (`pageScopes().cosmetics`), the response goes through `filterResponseData`
(`response-body.ts`): it is held until complete, filtered and passed on. Anything but a status 200 `text/html` page of at most 8 MiB that arrives
within 15 s passes untouched, as does everything when an error occurs.

`html-filter-core.ts` never writes the page out again. `scanTags` finds the tags in the original bytes; a copy with
every start tag numbered is parsed with `DOMParser` only to run the selectors; the matched elements are cut out of
the original by position. All other bytes stay as sent, whatever the encoding. When the scan and the parser
disagree, an element loses its number and stays. `tests/html-filter.test.ts` covers this, and
`tests/e2e-firefox/html-filters.mjs` checks it in a real Firefox.

What was removed is noted in `html:<tabId>`, since the page no longer shows it, and appears under “On this page”.

**Modifiers** (`modifiers-core.ts`, `modifiers.ts`) are three kinds of uBlock Origin network filters that no DNR rule can
express. `modifiers-compile.ts` reads them for the list compiler and My filters: the address part goes through the DNR
converter as an ordinary filter and only its condition is kept. The compiler takes them from the list text as its `!#if`
blocks read in Firefox and writes `public/modifiers/<rulesetId>.json`; the user's own are in `CompiledFilters.modifiers`.
`webrequest.ts` asks one `ModifierIndex` (`useModifiers`) about each request:

- `$replace=/pattern/text/flags` edits the text of a response. Only lists that may use `trusted-*` scriptlets and My
  filters can do that. It follows the scope of scriptlets (`pageScopes().scriptlets`) of the page that made the request.
  UTF-8 is edited as text; other encodings byte by byte, by filters in plain ASCII only.
- `$redirect-rule=name` gives a request the resource of that name if something else blocks it; it blocks nothing itself.
  The log shows such a request as replaced, with the rule that blocked it.
- `@@||site^$cname` keeps requests of a site's pages from being blocked under their canonical name.

Exceptions (`@@…$replace`, `@@…$redirect-rule`, with or without a value) apply across lists. A page may have HTML filters
and `$replace` filters: `editResponse` collects both and opens one stream, `$replace` first. Edits are noted in
`html:<tabId>` with the kind `replace`. `tests/modifiers.test.ts` and `tests/e2e-firefox/modifiers.mjs` cover them.

Filter updates carry neither HTML filters nor modifiers.

## 6. Request log and attribution

`request-log.ts` records `webRequest` events per tab into `log:<tabId>`, then pairs blocks, redirects and
exceptions with `getMatchedRules` results (`attribute` in `request-log-core.ts`, checked by the local
matcher `dnr-match.ts`). The dashboard and the DevTools panel share one view (`src/ui/request-log/RequestLogView.svelte`) and resolve a `RuleRef` to its filter text and list through
`describeRule` (static: `public/sources/<rulesetId>.json`; filter updates: `filterUpdateRules`).

Chromium allows 20 `getMatchedRules` calls in 10 minutes for the whole extension. `match-reads-core.ts` (pure)
paces them: one call reads every tab, only while a block waits for its rule (or, sparingly, to name
exceptions). Outcomes are logged at once; rule names follow with the next read, at most about a minute later
when many pages load. “Fix this site” cannot wait, since its first reload starts a new log: `namedLog` reads at
once, with two calls kept for it. Nothing else may call `getMatchedRules` on Chromium: the popup counters and the lifetime
`stats` count the log's blocks (`countBlocks`), and a page that is left waits in `logLeaving` until its
blocks are named. A page's first matches can come without their tab (`matchesOfPage`). Blocks no rule explains are another extension's (`LogEntry.foreign`) and are not counted.

“On this page” (`page-activity.ts`) recomputes hiding and scriptlet activity on demand with the same
scopes and lookups as injection (`scriptletFrame` and `injectedScriptletCalls` for scriptlet calls that come as data).
In Firefox's DevTools panel (`logRelay()`), the read side asks the
background instead (`request-log-relay-core.ts` messages, section 10), which runs the same functions.

Cookie banners in that view are recorded, not recomputed: `auto-reject.js` turns the library's messages into
`autoReject:banner` (`consentEvent`), and `consent-log.ts` keeps the outcome per frame in `consent:<tabId>` until
the main frame commits another page or the tab closes. An outcome only moves forward (`recordConsent`): platform
found → answering → one step answered → rejected, only hidden or failed. `readPageConsent` re-reads it without a
new scan when the key changes.

## 7. Fix this site

`fix-core.ts` (pure) builds suspects from the request log (blocked hosts) plus `cosmetics`, `scriptlets`,
`autoReject`, and bisects them. `fix.ts` applies each test: a tab-scoped session rule for hosts, and
`testExclusions()` (read by `pageScopes`) for the other kinds. Keeping a culprit writes `SiteSettings.allow`
(`SiteSettings.levelAllow` when only protection levels blocked the host, `isLevelOnly`) or sets the
matching `SiteSettings` switch to `false`.

## 7a. Breakage hint

`breakage.ts` records top-level commits per tab (`commitPage`: reloads of the same host within
`RELOAD_WINDOW_MS`, error counts reset per page) and the error counts the page probe reports
(`recordErrors`). The probe is two registered top-frame scripts at document_start, outside paused sites,
while `settings.breakageHint` is on (`syncBreakageProbe`, called from `syncEngine`): `breakage-probe.js` in
the main world (isolated worlds never receive a page's error events) and `breakage-relay.js` in the isolated
world. They agree on a random event name through a synchronous handshake (`PROBE_HELLO`, `PROBE_OFFER`)
that completes before any page script runs, so pages can neither see nor spoof the counts. The popup decides
with `breakageHint` (`breakage-core.ts`), adding what the request log shows was blocked, and sends
`breakage:clear` for “Not now” and before its own reloads; Fix this site clears the signals before each of
its reloads.

## 7b. Reports to list maintainers

`report-core.ts` (pure) holds the report: `reportRoute` / `parseReportRoute` for the dashboard's
`#/report?kind=…&page=…&lists=…` (kinds `missed`, `breakage`, `dangerous`), the issue text
(`reportTitle`, `reportBody`, `hidingFilters`) and the tracker address (`trackerLink`). Trackers are
`FilterList.report` in the catalogue (`ReportTracker`: GitHub markdown templates take `body`, issue
forms take their field ids, GitLab takes `issue[title]` / `issue[description]`; a form that takes no
body, or an address over `MAX_TRACKER_URL`, leaves the text to be pasted). Lists without a public
tracker (Peter Lowe's), My filters, subscriptions and site tweaks have no `report`.

Entry points: the popup's “Fix this site” in the `found` phase (`openDashboard(reportRoute(…))`;
request suspects keep the rules that blocked them in `Suspect.rules`, because the log loses them once
the host is allowed for a test), the warning page (`ThreatLookup.rulesets`), and the zapper, which
sends `report:open` (`report.ts`) because a content script cannot open extension pages; the
background takes the page address from `sender.url`, never from the message. The report page
(`pages/Report.svelte`) defaults the address to `pageAddress` (no query or fragment), reads the
filters that blocked a host from `fix:<tabId>` or the request log, and opens the tracker only on
“Open on …”. Velum itself sends nothing.

## 7c. Privacy report

`insights-core.ts` (pure) holds the model. Each request-log flush, after attribution, hands
`takeBlocks(log)` to `noteBlocks` (`insights.ts`): subresources blocked or redirected by an `ads-` or
`trackers-` ruleset (update rules count for their list; the user's filters, level rules, annoyance and
security lists do not), whose registrable domain is not the page's. `takeBlocks` marks entries
`inReport`, so later flushes skip them. The background batches them for a few seconds, then
`addBlocks` files each under its day (local date), its `trackerKey` (registrable domain, or the whole
host on shared hosting such as `cloudfront.net`) and a 32-bit salted hash of the page's site
(`siteHash`), and drops days past `KEEP_DAYS`. The salt is random per device and replaced on “Clear”.

The dashboard (`pages/Insights.svelte`, `insights-client.ts`) groups domains by owner with
`summarizeWeek` and Velum's own map `src/lists/entities.ts` (GPL-3.0; the Disconnect and Tracker
Radar lists are CC BY-NC-SA and must not be bundled), so a better map also improves past weeks.
`syncInsights` in `syncEngine` removes the data when `settings.privacyReport` is off; “Clear report”
sends `insights:clear`, handled in the recorder's queue so a flush in flight cannot restore it.

## 8. Filter updates

`.github/workflows/filter-updates.yml` runs `scripts/publish-updates.ts` every 6 hours and after each release, and
`updates.ts` checks as often (`CHECK_INTERVAL_MINUTES`). A
deployment replaces the whole site and a file belongs to one build id, so every run brings a file for each release
still in use (`releasesToServe`: replaced less than 60 days ago, at least 3, at most 10). Each release is compiled
and diffed with its own code in a git worktree; the list downloads are shared. A release that cannot be built keeps
its live file, and the `report` job fails after the deployment and names it (only “Re-run all jobs” builds it
again). Downloads, installs and compiles are tried again before a release counts as failed (`scripts/lib/retry.ts`;
the list compiler also retries each download that has no cached copy). The signing key is handed only to
the signing step.

`updates.ts` fetches `<UPDATE_URL><buildId>.json`, verifies the Ed25519 signature and validates every field
(`updates-core.ts`), then stores it. `syncEngine` applies it: network changes as dynamic rules 1000..9999
plus `updateStaticRules`; selector and scriptlet patches are read by `cosmetic.ts` and `scriptlets.ts`
through `updates-data.ts`. Changes to `host>>` filters, like those to `name.*` ones, wait for the next release. `$popup` filters travel as `ListPatch.popups`, in the shape of network changes (places in
`popups/<rulesetId>.json` to leave out, filters to add); `popups.ts` lays them over the bundled file. They use no
browser rules, so the rule budget does not apply, and since no browser checks them either, `validatePopupRule` takes
only conditions `matchesCondition` knows and rejects a block that would close every tab. Any failure rolls back
completely.

## 9. The user's filters

Sources are My filters (`user-mine`) and up to 20 subscriptions (`user-<sourceId>`); these ids act like
ruleset ids, so the request log, page activity, counters and Fix this site name the source.

1. **Compile** only in extension pages: `user-filters-compile.ts` runs `@adguard/dnr-converter` on top of the
   parser and lint in `user-filters-core.ts`. The dashboard compiles on save; subscriptions are refreshed
   daily by the background through a hidden page (`userFilters:compile`): an offscreen document on Chromium, a
   frame of the background page on Firefox. That frame shares the thread that answers requests, so compiling a
   list holds them up (about 0.1 s for a small list, 1.5 s for one the size of EasyList). The converter must
   never reach the background or popup bundle.
2. **Store** each source compiled under `userFilterData:<sourceId>`.
3. **Apply**: `syncUserFilterRules` plans network rules per source, all or nothing, within `USER_CAPS` and ids
   10000..29999, re-checking regexes with `isRegexSupported`. Element hiding and scriptlets are read through
   `user-filters-data.ts` (`activeUserView`) and follow `pageScopes`; scriptlets run through the bundled
   runners (section 4, “Navigation commit”). User exceptions also narrow the bundled lists. `$popup` filters are matched by `popups.ts` (section 4)
   and use no rule budget.
4. **Test on a page** (dashboard) checks unsaved filters against a tab's request log and elements without
   changing the page.

## 9a. Site tweaks

`src/lists/tweaks.ts` is the catalogue: groups (a site's hosts, or every site) and tweaks, each working
one way:

- **Filter tweaks** (`filters`, uBlock Origin syntax, no network filters): `compileTweaks`
  (`tweaks-core.ts`) runs them through `parseFilters` at build time into `public/tweaks/index.json`; any
  problem fails the build. At runtime `activeUserView` adds the ones in `settings.tweaks` as sources
  `tweak-<id>` after the user's own (`enabledTweakSources`), so injection, `pageScopes`, page activity and
  Fix this site treat them like My filters, and `describeList` names them. They never reach the network
  budget (`enabledSources`).
- **List tweaks** (`list`) switch a catalogue list; their state is the list's.
- **Script tweaks** (`script`) are bundled content scripts (`entrypoints/<script>.ts`) registered by
  `syncTweakScripts` (`tweaks.ts`) wherever scriptlets run (`pageScopes().scriptlets`).

`setTweak` (`src/lists/state.ts`) is the one writer for the dashboard page and the popup; the palette
saves `settings.tweaks` through `withTweak`. Backups keep known tweak ids only.

## 10. Messages

| Type | From → to | Handler |
| --- | --- | --- |
| `generic:keys` | `generic.js` → background | `background.ts` |
| `autoReject:eval`, `autoReject:settled` | `auto-reject.js` → background | `auto-reject.ts` |
| `autoReject:banner` | `auto-reject.js` → background | `consent-log.ts` |
| `zap:add`, `zap:remove` | zapper (top frame only) → background | `zapper.ts` |
| `fix:start`, `fix:answer`, `fix:keep`, `fix:cancel` | popup → background | `fix.ts` |
| `threat:lookup`, `threat:proceed` | warning page → background | `threats.ts` |
| `unwrap:proceed` | unwrap page → background | `privacy.ts` |
| `updates:check` | dashboard → background | `updates.ts` (extension pages only) |
| `userFilters:compile` | background → hidden page | `entrypoints/offscreen/main.ts` |
| `sync:enable`, `sync:disable`, `sync:now` | dashboard → background | `sync.ts` (extension pages only) |
| `breakage:errors` | `breakage-relay.js` (top frame) → background | `breakage.ts` |
| `breakage:clear` | popup → background | `breakage.ts` (extension pages only) |
| `report:open` | zapper (top frame only) → background | `report.ts` |
| `insights:clear` | dashboard → background | `insights.ts` (extension pages only) |
| `page:counts` | popup → background (Firefox only) | `background.ts` with `countPage` (`page-stats.ts`; extension pages only) |
| `log:tabs`, `log:read`, `log:activity`, `log:consent`, `log:dashboard` | DevTools panel → background (Firefox only) | `request-log-relay.ts` (extension pages only; read side, `log:dashboard` opens the dashboard's log of that tab) |
| port `velum:log-watch` | DevTools panel ↔ background (Firefox only) | `request-log-relay.ts` posts the tab ids whose `log:<tabId>` or `consent:<tabId>` changed (extension pages only) |

Handlers check `sender` (extension page, top frame) before acting; keep doing so for new messages.

## 11. Where to change what

| Task | Touch |
| --- | --- |
| Support new filter syntax in the user's filters | `user-filters-core.ts` (parse, lint), `filter-highlight.ts`, `tests/user-filters.test.ts`; shared shapes in `src/lists/syntax.ts`. |
| Add a filter list | `src/lists/catalog.ts` (regional lists need `languages` for first-run suggestions, and `report` when the maintainers have a public tracker), then `npm run lists`; check the default rule budget. |
| Add a global setting | `GlobalSettings` and `DEFAULT_SETTINGS` (`settings.ts`), `Settings.svelte`, the palette's `SWITCHES` (`commands.ts`), `syncEngine` if it changes rules. Backups and sync carry it automatically (`validateSnapshot` checks every key of `DEFAULT_SETTINGS`; non-boolean settings need their own check there). |
| Add a per-site field or other stored choice | `validateSite` / `validateSnapshot` in `backup-core.ts`, or it is dropped from backups and sync. |
| Add a per-site switch or Fix this site suspect | `SiteSettings`, `updateSite` cleanup, `hasExceptions`, `pageScopes`, `fix-core.ts` suspect kinds, Sites page. |
| Add a dynamic rule family | id range in `dnr.ts` and `CLAUDE.md`, a `sync…` function called from `syncEngine` that applies the rules through `net()`, `describeRule`, `countMatched` if it blocks; a new action or condition key also needs `webrequest-core.ts` (Firefox). |
| Inject something new into pages | background injection path, the scope it follows, and `page-activity.ts` so “On this page” reports it. |
| Add a site tweak | `TWEAKS` (and `TWEAK_GROUPS` for a new site) in `src/lists/tweaks.ts`, then `npm run lists`; `tests/tweaks.test.ts` checks it compiles cleanly. A new script tweak also needs `TweakScript`, `SCRIPTS` in `tweaks.ts` and its entrypoint. |
| Name the owner of a tracking domain | `ENTITIES` in `src/lists/entities.ts` (registrable domains, one company each, sorted; `tests/insights.test.ts` checks it). Never copy from CC BY-NC-SA entity lists. |
| Add a dashboard page | `entrypoints/dashboard/pages/`, the entry in `routes.ts` (sidebar and palette), its branch in `App.svelte`, demo data for the preview. |
| Add or change user-facing text | a key in the `messages.json` of every folder in `public/_locales` (`{name}` slots, plural forms of the language), `t('key')` / `tp('key', n)` in the code; `npm test` checks they match. |
| Add an interface language | `LOCALES` and `LOCALE_NAMES` in `src/i18n/index.ts`, its folder in `public/_locales` (a name browsers know), `npm run lists` for the clipboard notice, then check the popup and the dashboard at 360 px. |
| Support a uBlock Origin scriptlet | an entry in `UBO` (`scriptlet-calls.ts`), a file in `scripts/scriptlets/` if the library lacks it, cases in `tests/scriptlets.test.ts` and `tests/e2e/scriptlet-calls.spec.ts`. |
| Add a quick action | `QUICK_ACTIONS` and its title (`quick-actions.ts`), `commands` in `wxt.config.ts`, `TITLES` in `shortcuts-client.ts`. |
| Add a message | sender check in the handler, a type guard, a row in the table above. |

## 12. Tests

- Unit tests (`tests/*.test.ts`, vitest) cover the pure modules: `*-core.ts`, compiler (`compiler.test.ts`),
  `dnr-match`, scopes and levels.
- End-to-end tests (`tests/e2e/*.spec.ts`, Playwright) load `.output/chrome-mv3` into real Chromium; build
  first. `tests/e2e/fixtures.ts` launches Chromium with the build and exposes the service worker (`sw`);
  `helpers.ts` picks real filters from the compiled assets, so tests survive upstream list changes.
- Firefox end-to-end check (`tests/e2e-firefox/`, `npm run test:e2e:firefox`): see sections 5a and 5b.
- `.github/workflows/ci.yml` runs all of the above on every push to `main` and every pull request. Its
  Firefox job downloads the current release from Mozilla. Both browsers' jobs lift Ubuntu's AppArmor
  restriction on unprivileged user namespaces, which the managed-policy tests need; without it those tests
  fail in CI instead of being skipped.
- Breakage regression suite (`tests/breakage/`, `npm run test:breakage`, live sites, weekly in CI and on demand):
  `run.ts` launches three persistent Chromium contexts (plain, Velum Balanced, Velum Strict with
  `--strict`, set through `settings.defaultProfile` and confirmed by dynamic rule 2) and loads each site of
  `sites.json` in all of them at once. `collect.ts` records `LoadSignals` per load (status, navigation
  error, visible text length, page height (also when it scrolls in an element of its own), key selectors, uncaught errors, failed requests; a block is
  `net::ERR_BLOCKED_BY_CLIENT`) and a screenshot. `suite-core.ts` is the pure part: `compareLoads` turns a
  reference/Velum pair into findings (`broken`: load failed, content missing, key element gone; `suspect`:
  collapsed layout, missing-script errors per `isMissingScriptError` from `breakage-core.ts`, other new
  errors, first-party resources blocked or failing, first party by `siteOf` plus the site's `firstParty`
  domains). A site whose reference load fails is `unavailable`. Attempts repeat while findings remain, and
  `reproducible` keeps only findings every attempt produced. `diffBaseline` sorts findings into new, known
  (`baseline.json`, keyed `siteId/mode`) and fixed; only new `broken` findings fail the run. Reports
  (`report.html`, `report.md`, `results.json`, `screenshots/`) go to the git-ignored `breakage-report/`.
  `tests/breakage-suite.test.ts` covers the core, and `tests/e2e/breakage-suite.spec.ts` runs
  `collect.ts` and `compareLoads` offline against routed fixture pages. `.github/workflows/breakage.yml`
  runs the suite in CI once a week (every site, with `--strict`) and when started by hand, never on pushes
  or pull requests. It makes up to three attempts instead of the default two, so passing trouble on a site
  does not fail the run.
