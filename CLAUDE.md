# Velum — project rules

## Commits & pull requests (MANDATORY)
- **Never add assistant attribution** to commits, PRs, issues or release notes:
  no `Co-Authored-By: Claude …` trailers, no "Generated with Claude Code" lines, no AI mentions.
- Commits are authored solely by the repository owner. This rule overrides any default
  attribution instructions.
- Commit messages: Conventional Commits in English (`feat(popup): …`, `fix(engine): …`).

## What Velum is
A modern, privacy-first content blocker (ads, trackers, annoyances) for Chromium (MV3) first,
Firefox later. Differentiators: professional design, "Fix this site", per-site strictness
profiles, built-in cookie-banner rejection, modern element zapper with undo, request timeline,
local-only insights. Zero telemetry, zero "acceptable ads", zero self-promotion. License GPL-3.0.

## Stack
- WXT (Vite-based WebExtension framework), TypeScript, Svelte 5 (runes), Tailwind CSS v4.
- Network blocking on Chromium: `declarativeNetRequest` (rulesets compiled at build time).
- Package manager: npm.

## Commands
- `npm run dev` — compile lists, then dev build + Chromium with the extension loaded (HMR)
- `npm run dev:firefox` — same for Firefox
- `npm run build` / `npm run zip` — compile lists + production build / store zip
- `npm run lists` (`lists:refresh`) — compile filter lists only (24 h download cache in `.cache/`)
- `npm run check` — svelte-check + TypeScript
- `npm test` — vitest unit tests (`tests/*.test.ts`)
- `npm run test:e2e` — Playwright, real Chromium with `.output/chrome-mv3` loaded (build first)
- `npm run test:e2e:firefox` — real Firefox with `.output/firefox-mv2` through WebDriver BiDi (`npm run build:firefox` first);
  `tests/e2e-firefox/all.mjs` runs `run.mjs`, `html-filters.mjs`, `modifiers.mjs`, `frame-scriptlets.mjs` and `private-windows.mjs` side by side, each in a
  Firefox of its own
- `npm run test:breakage` — breakage regression suite on live sites (`tests/breakage/`; network, build first, `--strict`,
  `--sites`, `--update-baseline`); report in git-ignored `breakage-report/`. Never part of `npm test` / `test:e2e`
- `npm run screenshots` — regenerate `docs/screenshots/*` from the design preview
- `npm run store:images` — store screenshots and promo tiles in `store/images/` (build first; the images are English only)
- `npm run store:translated` — store listings whose translation is older than the English text; `-- <name>…` records the
  ones translated again (never record a language without translating the changed lines first)
- `npm run i18n:sheets` — CSV sheets for native speakers in git-ignored `translation-review/`; questions about doubtful texts
  are in `scripts/translation-questions.json` (remove one when it is answered)
- `npm run build:firefox:offline` — Firefox build from `.cache/lists` only; the sources zip rebuilds the
  package file for file this way (keep the build reproducible: no run times or absolute paths in generated files)

## Layout
Flows between modules and where to add features: `docs/ARCHITECTURE.md`. Folder notes: `src/engine/CLAUDE.md`.

- `entrypoints/` — WXT entrypoints: `background.ts`, `popup/`, `dashboard/`, `generic.ts`
  (unlisted content script registered with the generic CSS; reports class/id keys for lazy generic
  hiding), `procedural.ts` (unlisted content script, injected only on sites with procedural filters), `auto-reject.ts`
  (unlisted content script for cookie-banner “reject all”, injected on navigation commit), `zapper.ts`
  (unlisted content script, the element zapper; injected into the top frame from the popup),
  `warning/` (the malicious-site warning page dangerous-host navigations are sent to),
  `autoplay.ts` (unlisted content script for the “Stop autoplaying video” tweak, registered in every frame
  where scriptlets run while it is on), `activity.ts` (unlisted content script, the request log's page-activity probe; injected from the
  dashboard on request), `breakage-probe.ts` / `breakage-relay.ts` (registered top-frame scripts for the
  breakage hint: main-world error counter and its isolated-world relay), `gpc.ts` (unlisted main-world script exposing `navigator.globalPrivacyControl`,
  registered on every site except paused ones), `unwrap/` (the link-unwrapping page tracking-redirector
  navigations are sent to; decodes the destination and replaces itself with it), `devtools/` + `devtools-panel/` (the DevTools page and its “Velum” panel, the request log
  of the inspected tab; in Firefox it reads through the background), `offscreen/` (hidden page that
  compiles the user's filters for the background, opened for one batch and closed: an offscreen document on
  Chromium, a frame of the background page on Firefox)
- `src/ui/` — design system (tokens in `src/ui/tokens.css`, shared Svelte components), the request log view
  shared by the dashboard and the DevTools panel (`request-log/RequestLogView.svelte`), command palette search
  (`palette.ts`; the dashboard's commands are in `entrypoints/dashboard/commands.ts`)
- `src/engine/` — network rules API `net.ts` (the browser's DNR on Chromium; on Firefox Velum's blocking
  `webRequest` engine: `webrequest-core.ts` matcher and DNR semantics, `webrequest.ts` listeners and state), cosmetic
  (`cosmetic.ts`; lazy generic model `generic.ts`, shared with the compiler),
  procedural (`procedural.ts`, shared with the compiler) and scriptlet (`scriptlets.ts`) engines
  (`scriptlet-calls.ts`: which bundled scriptlet a filter's call runs, shared with the compiler; `scriptlet-runner.ts`:
  how calls that come as data meet the packaged code in a page),
  HTML filters on Firefox (`html-filter-core.ts` cuts elements out of a page's bytes, `html-filter.ts` background),
  `$replace`, `$redirect-rule` and `$cname` on Firefox (`modifiers-core.ts` model and lookups, `modifiers-compile.ts` reader
  for both compilers, `modifiers.ts` background), response editing for both (`response-body.ts`),
  quick actions (`quick-actions.ts` keyboard shortcuts and right-click menu, `shortcuts-client.ts` Settings),
  private windows (`private-tabs.ts`),
  request log (`request-log.ts` recorder, `request-log-core.ts` model + attribution,
  `request-log-relay-core.ts` / `request-log-relay.ts` Firefox DevTools panel's reads through the background,
  `dnr-match.ts` DNR condition matcher, `request-log-client.ts` read side for the UI,
  `page-activity-core.ts` / `page-activity.ts` hiding and scriptlet activity per page,
  `consent-log-core.ts` / `consent-log.ts` what auto-reject did with a page's cookie banners),
  page scopes (`scopes.ts`: where hiding, scriptlets and auto-reject run; shared by background and UI),
  “Fix this site” (`fix-core.ts` pure bisection, `fix.ts` background driver, `fix-client.ts` popup),
  breakage hint (`breakage-core.ts` signals and decision, `breakage.ts` background, `breakage-client.ts` popup),
  cookie auto-reject (`auto-reject.ts`: per-frame rule selection, page snippets),
  element zapper (`zapper-core.ts` selector candidates and checks, `zapper.ts` background,
  `zapper-client.ts` popup), reports to list maintainers (`report-core.ts` issue text, tracker addresses and the
  `#/report` route; `report.ts` background for the zapper), privacy report (`insights-core.ts` model and weekly summary,
  `insights.ts` background recorder, `insights-client.ts` dashboard), privacy (`privacy.ts`: clean links, link unwrapping and Global Privacy Control rules;
  `unwrap.ts`: redirector and AMP patterns, shared with the unwrap page; `url-skip-core.ts` / `url-skip.ts`: `$urlskip` filters; `threats-core.ts` / `threats.ts`:
  malicious-site warning; `popups-core.ts` / `popups.ts`: `$popup` filters, closing ad tabs; `leaks.ts`: hyperlink auditing
  and WebRTC IP handling through the `privacy` API), the user's filters (`user-filters-core.ts` parser, lint, rule
  budget and lookups; `user-filters-compile.ts` page-side compiler with the DNR converter; `user-filters-data.ts`
  read side and store helpers; `user-filters.ts` background; `user-filters-client.ts` dashboard;
  `user-filters-ids.ts` rule ids for `dnr.ts`; `filter-highlight.ts` editor tokens), shared syntax helpers
  (`selectors.ts` selector checks, `scriptlet-args.ts`)
- `src/lists/` — filter-list catalogue, download, cache; `entities.ts` (Velum's own company map for the privacy report); site tweaks catalogue (`tweaks.ts`, compiled by
  `tweaks-core.ts` in `src/engine`, script tweaks registered by `src/engine/tweaks.ts`); `preprocess.ts` (`!#if`, `!#include`), `syntax.ts`
  (line shapes, site-exception options) and `network-options.ts` (option aliases, filter identity), shared by the list
  compiler and the user's filters
- `src/storage/` — typed settings (`settings.ts`); what applies to a page and which parent site sets it (`site-state.ts`); temporary pauses (`pauses.ts`, ended by `src/engine/pauses.ts`); managed configuration (`managed-core.ts` policy validator,
  locks and read-time merge; `managed.ts` reads `storage.managed`; schema in `public/managed-schema.json`); backup and sync: `backup-core.ts` (snapshot, validator,
  backup file crypto, sync chunks), `backup.ts` (read/apply, shared), `backup-client.ts` (dashboard),
  `ublock-import-core.ts` (uBlock Origin backup reader and merge),
  `sync.ts` (background)
- `store/` — store submissions: listing text (`listing.en.md` and its translations in the interface languages
  and the Spanish of es-AR, es-CL and es-MX, compared by `tests/store.test.ts`; change all of them together:
  `translations.json` keeps the English lines each was translated from, written by `npm run store:translated`), permission and privacy answers, Firefox review notes,
  generated images; `.github/workflows/publish.yml` submits a release's packages
- `scripts/` — build-time tooling: `build-lists.ts` (lists → DNR rulesets, cosmetic CSS/JSON,
  scriptlet scripts, HTML filters, redirect resources), `lib/` (split, badfilter, optimise, scriptlets, html,
  redirects, firefox, update-diff), `scriptlets/` (Velum's own scriptlets, `velum*.js`), `updates.ts` and
  `publish-updates.ts` (signed filter updates; the latter for every release in use), `screenshots.ts`
- Generated, git-ignored: `public/rulesets/`, `public/sources/` (source filter per rule),
  `public/cosmetic/` (`.css` static generic, `.generic.json` lazy generic, `.json` per-site), `public/scriptlets/`,
  `public/redirects/`, `public/threats/` (security-list hosts), `public/popups/` (`$popup` filters), `public/skips/` (`$urlskip` filters), `public/html/` (HTML filters) and `public/modifiers/` (`$replace`, `$redirect-rule`, `$cname`; both Firefox builds only), `public/tweaks/` (compiled filter tweaks), `src/lists/generated/index.json` (an empty index is created on
  `npm install` so the project type-checks before lists compile)

## Working efficiently
- Orient with Prowl before reading whole files: `prowl brief <path>`, `prowl search "<question>"`,
  `prowl find <symbol>` then `prowl def <id>`, `prowl impact <path>` before a change.
- Use an `Explore` or `prowl:code-scout` subagent on a cheaper model (sonnet or haiku) for broad searches,
  and for running tests or builds and reporting only failures.
- Keep design decisions, security-sensitive code (filter updates, selector validation, message sender
  checks) and code review in the main session.
- Record design decisions of multi-session work in memory as soon as they are made.
- Update `docs/ARCHITECTURE.md` when a flow, a storage key, a message or a DNR id range changes.

## Conventions
- All repo docs, comments and store texts (except the `store/listing.<language>.md` translations) are in English and professionally formatted
  (README, docs/ROADMAP.md, PRIVACY.md, CONTRIBUTING.md). Keep them current with each milestone.
- Ruleset ids are `<category>-<listId>` (`rulesetIdFor`); the prefix drives counter categories.
- Keep the total of default-enabled rules under Chromium's 30k guaranteed static-rule quota.
- UI copy lives in `public/_locales/<folder>/messages.json`, ten languages (`LOCALES` in `src/i18n`; the folder of
  `pt-BR` is `pt_BR`, of `zh-CN` `zh_CN`), read by Velum's own `t()` / `tp()` (`src/i18n`),
  not `browser.i18n.getMessage`: `settings.language` (`auto` = the browser's) may differ from the browser.
  `{name}` slots (never `$word$`, the browser's placeholder syntax), plurals as `<key>_one/_few/_many/_other`
  (each language has exactly the forms it uses: Ukrainian all four, Japanese and Chinese only `_other`). Pages call `initI18n` before mounting; a language change reloads Velum's pages.
  Content scripts get their messages from the page that injects them (the zapper: `__velumZapperText`, set by
  `startZapper`). Every new user-facing string goes into every folder's file (`tests/i18n.test.ts` checks keys, slots and
  plural forms). The clipboard notice's texts are compiled into its scriptlet from all of them. Catalogue texts go through `src/lists/texts.ts` (English stays in the catalogue; the
  messages must match it). Engine errors are `TextError(key, vars)`; errors and lint problems stored by the
  background or the offscreen document keep their `Text` (`errorText`, `Problem.text`) beside the English. Markup inside a sentence goes through `Message.svelte` slots, never HTML in messages.
- Design: use tokens from `src/ui/tokens.css`; no raw hex colours in components. Text colours keep 4.5:1 on their surfaces
  (`tests/contrast.test.ts`); `text-ok/warn/off` are darker shades than the fills `bg-ok/warn/off`. A new page or state goes
  into `tests/e2e/accessibility.spec.ts` (axe-core, WCAG 2.2 AA).
- Firefox for Android runs the Firefox build: `isAndroid` (`src/platform/ext.ts`) is the only switch (sync off,
  `mobile:` variant via `markMobile()`). Layouts must fit 360 px: use `sm:`/`md:`/`lg:` breakpoints, no fixed
  multi-column grids or widths without a narrow fallback.
- Popup must open fast: keep its bundle small, no heavy deps in `entrypoints/popup`. Shared modules it reaches must not
  import `src/lists/compiled.ts` (the list index; `BUILD_ID` is in `build-id.ts`) or `cosmetic.ts` (host patterns are in
  `host-patterns.ts`); `tests/e2e/popup-bundle.spec.ts` checks the build.
- `siteOf` (`dnr-match.ts`) uses the Public Suffix List only where `usePublicSuffixes()` was called (background,
  dashboard); never import `public-suffixes.ts` (`tldts`) from code the popup bundles.
- `storage.session` holds every tab's request log: never read it whole (`get(null)`) per navigation or message.
- Scriptlets come from `@adguard/scriptlets` and, where it lacks one, from `scripts/scriptlets/velum*.js`; both are
  embedded verbatim into generated files; never evaluate code from strings at runtime. Filters' calls are mapped to
  them only in `scriptlet-calls.ts` (`resolveCall`), which returns null for any form it cannot carry over exactly:
  the library takes uBlock Origin's named arguments as positional ones and would silently do nothing. AdGuard's
  lists use the same `+js()` syntax with positional arguments, which must pass unchanged. Trust (`isTrustedOnly`)
  is checked on the resolved name, so a trusted variant must be called `ubo-trusted-…`, and the scriptlet itself refuses what only
  that name may do (filter updates skip `resolveCall`). HTML or queries that carry code (`onerror=`, `=call(…)`) are left out. Scriptlet content scripts are session-scoped on purpose:
  persisting their match patterns makes every registration change take seconds.
- Scriptlet calls that come as data (My filters, subscriptions, filter updates, `host>>` filters) reach a frame through one
  `injectScriptletCalls` per document (`scriptlet-runner.ts` allows one hand-over); never inject a second batch.
  `host>>` filters (every frame inside that site) go by the page in the address bar: read it with `scriptletFrame`, for
  injection and for “On this page” alike, never `location.ancestorOrigins` (Firefox before 148 lacks it). Never register them.
- Dynamic rule ids: 1/7 = paused sites (7 allows their pages' requests one by one: Chromium applies
  `allowAllRequests` too late for a page's first requests), 2/3 = Strict/Lockdown levels, 5/6 = their rules for loopback pages,
  4 = Global Privacy Control header,
  10..29 = clean links (tracking-parameter redirects, split to fit Chrome's RE2 memory budget), 30..49 = link unwrapping
  (redirectors → `unwrap.html#<url>`, AMP → publisher), 50..59 = malicious-site warning (security-list hosts →
  `warning.html#<url>`), 100..999 = level rules of sites with level exceptions (`levels-core.ts`: 100..549 Strict, 550..999 Lockdown),
  1000..9999 = filter updates, 10000..29999 = the user's filters (My filters, then subscriptions), 30000..30999 = redirectors named by `$urlskip`
  filters (30999 sends the marked addresses to `unwrap.html`), 100000+n = per-site
  exceptions; session rule id = tab id for “Fix this site” tests, and ids counting down from 2^31 - 1 for
  “Continue anyway” on the warning page, and from 2_099_999_999 down for “Continue anyway” on the unwrap page
  (tab ids can be large; never derive these from the tab id). Privacy rules use `USER_PRIORITY - 1`,
  so the paused-site `allowAllRequests` rule turns them off. Level exceptions (`levelAllow`, everywhere and per
  site), the loopback exemption and `CHECK_DOMAINS` (Cloudflare's check, which guards whole sites) are
  `excluded*Domains` on the level block rules, never `allow` rules, so list blocks still apply. A DNR rule without `resourceTypes`
  skips `main_frame`; list every type when a rule must apply to pages too. User overrides use
  `USER_PRIORITY` (above `$important` list rules); level blocks use `USER_PRIORITY - 1`.
- Link unwrapping: each redirector pattern must require an http(s) destination, so a matched
  address can always be unwrapped (the unwrap page cannot fall through to the redirector: the rule
  would fire again). `unwrap.html` is web-accessible with `use_dynamic_url`; Chrome resolves
  `runtime.getURL` in `regexSubstitution` to the per-session address. Redirector filters match the whole address
  (`pattern.*`): Chrome (and Velum's Firefox engine) replaces only the matched part, Firefox's own DNR the whole URL. “Continue anyway”
  is a session `allow` rule for addresses beginning with that one in that tab (main frame only), removed when the tab closes.
- `$urlskip` filters (`url-skip-core.ts`) mark a matched address with a user name (`velum-skip-<rulesetId>`), and one regex
  rule sends marked addresses to the unwrap page. The request log takes the mark off (`withoutMark`).
  They may match addresses without a destination: the page then lets
  them through by itself. Keep them below `USER_PRIORITY - 1`, so that this never lifts the malicious-site warning.
- Network rules go through `net()` (`src/engine/net.ts`), never `browser.declarativeNetRequest`: on Firefox
  they are applied by Velum's blocking `webRequest` engine with Chromium's DNR semantics (same ids and
  priorities; ties allow > allowAllRequests > block > upgradeScheme > redirect; `allowAllRequests` carried
  through the frame tree; `modifyHeaders` above the highest allow; response-header conditions at
  `onHeadersReceived`). It keeps dynamic rules in `webRequestRules` and enabled rulesets / switched-off rules
  in `webRequestState` (`storage.local`), session rules in `webRequestSession` (`storage.session`), matched
  rules in memory. Firefox has no static-rule budget (`EngineStatus.unlimited`). The engine registers
  itself from the background (`useWebRequestEngine`), so pages never bundle it; pages ask the background
  (`page:counts` for the popup counters). Its listeners are added first in the background, so Firefox holds
  requests at start-up until they are in place. The Firefox build has `webRequestBlocking` and no DNR.
- `$badfilter` works across lists at compile time (`scripts/lib/badfilter.ts`), only from lists that are on by default.
  `reason=` is part of a filter's identity (`filterKey`), and `$doc,reason=tracker` is left out on purpose (`isTrackerPage`).
- Malicious-site warning: security lists stay static rulesets for subresources; the compiler also
  writes the hosts they block outright (or as pages, `$doc` / `$all`) to `public/threats/<rulesetId>.json` (`blockedHosts`), and the
  background builds `main_frame` redirect rules from the enabled ones. “Continue anyway” is a session
  `allow` rule (every resource type) for the listed host in that tab, removed when the tab closes.
- `$popup` filters never become DNR rules (a rule cannot tell a new tab from a link followed in place): never put
  them in `public/rulesets/`. `splitPopup` takes them out for both compilers; `popups.ts` matches the tabs pages
  open and closes them. Never close a link the user clicked or a tab `keptByUser` covers. Closed tabs go to the
  opener's request log with `RuleRef.popup`; keep the watch list in memory only. Filter updates change them as
  `ListPatch.popups`; a new condition key must be added to `POPUP_CONDITIONS` (`updates-core.ts`), or updates leave it out.
- CNAME uncloaking (Firefox only, `dns` permission, `settings.uncloakCname`): a request that goes ahead
  without an exception is checked again as `scheme://<canonical name>/`, and only a `block` counts. Never
  look up requests that go through a proxy (the lookup would bypass it), pages, or canonical names of the
  same site. Canonical names stay in memory only; the match carries `cname` for the request log and report.
- Leak hardening uses browser-wide `privacy` settings, so it also applies on paused sites. A switch
  that is off releases the setting (`clear`), never forces the opposite value; settings controlled by
  a policy or another extension are left alone and flagged in Settings (`blockedLeakSettings`).
- A site's entry covers its subdomains. Show and change a page's pause, level or auto-reject switch where it is set
  (`siteState`, `pauseSite`, `setSiteProfile`, `setSiteAutoReject`), never by adding an entry for the subdomain.
  `SiteSettings.hide` is exact host only.
- Private windows: what happens there never reaches `storage.local`. Logs of private tabs carry `TabLog.private`;
  counters and the privacy report skip them. New recorders ask `isPrivateTab` first.
- Clipboard protection (ClickFix): uBlock filters' `prevent-clipboard-write` through Velum's own scriptlet;
  `settings.clipboardGuard` off leaves it unregistered, and calls that filter updates bring are dropped
  (`isClipboardGuardCall`). It has no patterns of its own.
- Quick actions (`zap`, `pause`, `log`) use the popup's helpers and respect the same policy locks. Firefox for Android has
  neither `commands` nor `contextMenus`.
- HTML filters (`##^`, Firefox only): never serialise the page; cut matched elements out of the original bytes by
  position. They follow the element-hiding scope, and any doubt or error passes the page untouched. `public/html/`
  stays out of the Chromium build.
- Modifiers (`$replace`, `$redirect-rule`, `$cname`, Firefox only) never become DNR rules: `isModifier` takes them out for both
  compilers. `$replace` can do anything to a page, so only lists with `trusted: true` and My filters may use it, and it
  follows the scriptlet scope. All edits of one response go through one stream (`rewriteBody`); never open a second one.
- Temporary pauses (`pauses` in `storage.session`) are laid over the sites in `getSites`; never write them into
  `sites`. Read whether a site is paused with `getSites` / `getSite`, never `getStoredSites`.
- Element hiding and scriptlets take a `HostScope` (`all` minus hosts, or only hosts): Relaxed
  sites, paused sites, per-site switches and running “Fix this site” tests all narrow it.
- Cookie auto-reject uses `@duckduckgo/autoconsent` (MPL-2.0). Its `compact-rules.json` and licence
  are copied into the build by the `build:publicAssets` hook in `wxt.config.ts` (`autoconsent/`);
  never fetch rules at runtime. Main-world steps run only the library's predefined `evalSnippets`,
  looked up by id in the background. Always `optOut`; heuristics in `reject` mode only. Its scope is
  `autoRejectScope` (global switch, not Relaxed, not paused, not `SiteSettings.autoReject === false`). Where a site's
  switch is off, the cookie-notice lists do not hide either (`consentHiding`, `hidingLists` in `scopes.ts`): the
  banner is left to the user.
  In frames where it runs, site-specific hiding of lists marked `consent: true` in the catalogue waits
  for `autoReject:settled` (reject first, then hide).
- Lazy generic hiding: the compiler files generic selectors under their leading `.class` / `#id`
  (`genericKey`), or `*` when lifted on some site; the rest stay static CSS. `generic.js` sends
  `generic:keys` batches; the background answers with `insertCSS` (USER origin). Cookie-notice lists
  are compiled fully lazy (`allLazy`) and held until `__velumGeneric.release()` (called by
  auto-reject on settle).
- Breakage hint: signals live only in `storage.session` (`hint:<tabId>`) and are decided in the popup
  (`breakageHint`); never persist or send them. The page probe hands over counts only, never error text,
  over an event name the relay picks at random during a document_start handshake; it keeps nothing on
  `window`. Reloads Velum causes (Fix this site, “Reload to apply”) clear the signals first.
- Per-site switches and “Fix this site” suspect kinds share names (`cosmetics`, `scriptlets`,
  `autoReject`): keeping a found suspect sets that `SiteSettings` key to `false`.
- Element zapper rules live in `SiteSettings.hide` (exact host, top frame only, at most 200 per site).
  They apply at every level but not on paused sites (`userHidingFor`). The background accepts
  `zap:add` / `zap:remove` only from top frames and only selectors that pass `isSafeSelector`
  (no `{`, `}`, `;`, comments or at-rules), since it has no DOM to parse them.
- Reports to list maintainers: Velum never sends a report. The dashboard's `#/report` page shows the
  draft and opens the list's tracker (`FilterList.report`) only when the user clicks “Open on …”; the page
  address defaults to origin + path (`pageAddress`). `report:open` is accepted only from top frames of web
  pages, with selectors that pass `isSafeSelector`; the page address comes from `sender.url`.
- The request log is session-only (`storage.session`, `log:<tabId>`) and observe-only
  (`webRequest` without blocking). Never persist it to `storage.local` or send it anywhere.
  On Chromium `getMatchedRules` is limited to 20 calls in 10 minutes: only the recorder calls it, paced by
  `match-reads-core.ts`; counters come from the log (`countBlocks`).
  Firefox's DevTools panel (only content-script APIs) reads it through the background: `log:*` messages and
  the `velum:log-watch` port, accepted only from extension pages (`fromExtensionPage`), read-only.
- Cookie banners in “On this page” are recorded as they are answered (`consent-log-core.ts` / `consent-log.ts`,
  `consent:<tabId>` in `storage.session`), dropped when the tab moves on; never persist or send them. “Rejected” comes only
  from the library's `autoconsentDone` (`optOutResult` may be one step, a cosmetic rule only hides).
- Page activity (“On this page” in the request log) is otherwise computed on demand from the dashboard and
  never stored. It must use the same scopes and selector lookups as injection (`pageScopes`,
  the `*Selectors` functions in `cosmetic.ts`, `scriptletFilesFor`); scriptlet tables are read from
  the generated files' JSON data lines (`parseScriptletTable`), never by running them.
- Filter updates: one signed file per build id, `<UPDATE_URL><buildId>.json` (`{ payload, signature }`,
  Ed25519 over the payload text). Every deployment must bring a file for each release still in use
  (`releasesToServe` in `scripts/publish-updates.ts`); the signing key goes to the signing step alone. Verify the signature, then validate every field (`validateUpdate`),
  before storing or applying anything; any failure applies nothing. Fetch with `credentials: 'omit'`,
  no referrer and no custom headers; never add identifiers. Never accept a file older than the update
  in effect. Updates carry data only: scriptlet calls run through the bundled runners
  (`scriptlets/lib/<fn>.js`, handed over through `__velumScriptlets`). Network changes per list are all
  or nothing within `UPDATE_CAPS` (planned in catalogue order); changed bundled rules are switched off with
  `updateStaticRules`. A new build id, the setting turned off or a rule the browser rejects rolls back
  completely. Update rules keep their origin list (`filterUpdateRules`), so counters, the request log
  and “Fix this site” name the list. The e2e test builds its own copy (`VELUM_OUT_DIR`,
  `VELUM_UPDATE_URL`, `VELUM_UPDATE_PUBLIC_KEY`) that trusts a throwaway key.
- Backup and sync share one `Snapshot` (`settings`, `sites`, `lists`, `userFilters` as written; never compiled
  data, stats, logs or filter updates). Backup files and synced data are untrusted: `validateSnapshot` checks
  every field before `applySnapshot` writes the four keys in one `storage.local.set`. Backups are encrypted
  by default (AES-256-GCM, PBKDF2-SHA-256 600k, header as associated data). Sync is opt-in; the background is
  its only writer (`sync:*` messages from extension pages), stores `velum:meta` + `velum:<n>` gzip chunks
  within the 8 KB item / 100 KB total quotas, last writer wins, hashes in `syncState` stop echoes, no
  device identifiers; turning it off removes Velum's data from the account. Svelte `$state` proxies do
  not serialise into extension storage (arrays become `{}`): hand storage plain objects (`$state.raw`).
- Import from uBlock Origin (`ublock-import-core.ts`) only adds to the current snapshot and must stay idempotent;
  the file is untrusted, and the merged snapshot passes `validateSnapshot`. New catalogue lists go into `LIST_KEYS`.
- The user's filters (“My filters”, subscriptions) compile only in extension pages (dashboard, the hidden page `offscreen/`):
  `@adguard/dnr-converter` must never reach the background or the popup bundle (the dashboard loads
  `user-filters-compile.ts` with a dynamic import). Each source is stored compiled under `userFilterData:<id>`
  (settings in `userFilters`); write the data and the settings in one `storage.local.set`. Network rules are planned
  per source, all or nothing, within `USER_CAPS`; the background re-checks regexes with `isRegexSupported`.
  Element hiding and scriptlets follow `pageScopes` like the lists; user exceptions (`lifted`, `$elemhide`,
  `$generichide`, `$jsinject`, `host#@#+js()`) also narrow the bundled lists. Scriptlets run through the bundled
  runners (`runScriptletCalls`); subscriptions may not use `trusted-*`. Ruleset-like ids are `user-<sourceId>`
  (`user-mine` for My filters), so the request log, page activity and counters name the source.
- Site tweaks (`src/lists/tweaks.ts`) work through filters, a catalogue list or a bundled script, never
  more than one. Filter tweaks are uBlock Origin syntax without network filters, compiled at build time
  (a problem fails the build) and applied as `tweak-<id>` sources of `activeUserView`, after the user's
  own, so they follow `pageScopes` like My filters. List tweaks are the list's state; filter and script
  tweaks live in `settings.tweaks` (known ids only, catalogue order: `withTweak`). Script tweaks run in
  the isolated world wherever scriptlets run and expose nothing to the page.
- Managed configuration (organisations, `storage.managed`): a policy is merged at read time in `getSettings`,
  `getSites`, `getListOverrides` and `getUserFilters`; never write it into `storage.local`. Writers, backups and
  sync use the `getStored*` readers. Whatever a policy sets is locked: disable the control and show
  `ManagedNote` (`settingLocked` / `listLocked` / `siteLocked`). Policy data is untrusted: `validatePolicy` takes
  each entry whole or ignores it. A new manageable setting goes into `MANAGED_SETTINGS` and the schema
  (`tests/managed.test.ts` compares them). Inert on Android (`isAndroid`). The e2e tests run the browsers in a user
  and mount namespace with an overlay on `/etc` to give them real policy files.
- Privacy report: `insights` in `storage.local` keeps, per local day, blocked third-party domains with
  request counts and salted 32-bit hashes of the sites (never site names), for `KEEP_DAYS`. Only blocks
  of `ads-`/`trackers-` rulesets the request log attributed count (`takeBlocks`, marked `inReport`).
  Owners come only from `src/lists/entities.ts` (GPL-3.0, written by hand): never bundle the Disconnect
  or DuckDuckGo Tracker Radar entity lists (CC BY-NC-SA). `settings.privacyReport` off deletes the data;
  it is not part of backups or sync.
