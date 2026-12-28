# Roadmap

Velum ships in small, verifiable milestones. Each one ends with passing unit and end-to-end tests.

## Market context (December 2026)

| Product | Strengths | Gaps Velum targets |
| --- | --- | --- |
| **uBlock Origin** | Most capable engine (GPL-3.0) | Removed from the Chrome Web Store on 31 August 2026 with the end of Manifest V2. The interface is built for experts. |
| **uBlock Origin Lite** | Efficient, fully declarative MV3 | No custom filters, dynamic filtering or logger. Lists update only with extension releases. |
| **AdGuard** | Broad feature set | Dense interface and upsell to paid products |
| **Ghostery** | Approachable tracker focus | Less control for advanced users |
| **AdBlock / Adblock Plus** | Large install base | “Acceptable Ads” and the extension’s own donation prompts |

Recurring user pain points: site breakage with no clear fix, cookie banners, anti-adblock walls,
no explanation of *why* something was blocked, and dated UX.

---

## ✅ v0.1: Foundation
- WXT + Svelte 5 + Tailwind CSS v4, light/dark design tokens
- Popup: per-site pause, protection level, live counters
- Dashboard: overview, filter lists, sites, settings
- Per-site pause through one dynamic `allowAllRequests` rule

## ✅ v0.2: Real blocking
- List compiler (`scripts/build-lists.ts`): download cache, `!#if` / `!#include`
  preprocessing, network → DNR via `@adguard/dnr-converter`, RE2 regex validation
- **Rule optimiser:** merges host-only filters into `requestDomains` rules. 11 lists,
  ≈140k filters → ≈26k rules
- Static rulesets toggled from the dashboard, with a rule-budget planner and over-budget warnings
- Cosmetic filtering: generic CSS through registered content scripts, site-specific CSS through
  user-origin `insertCSS`, `$generichide` / `$elemhide` exceptions
- End-to-end tests in real Chromium (Playwright)

## ✅ v0.3: Scriptlets and redirects
- Scriptlets from AdGuard Scriptlets (GPL-3.0), which also runs uBlock Origin `+js(…)` syntax
  through its `ubo-*` aliases: ≈12,700 scriptlet filters, ≈94% supported, ≈39,000 site scriptlets
- One self-contained script per list and scriptlet, sharded for large lists, registered in the
  page’s main world at `document_start` only on the sites that need it; `name.*` sites injected on
  navigation commit
- Exceptions across lists: `#@#+js(…)`, `#@#+js()`, `$document`, `$elemhide`, `$jsinject`, and
  `$generichide` for generic scriptlets; `trusted-*` scriptlets only from trusted lists
- `$redirect` rules with 26 bundled resources (no-op scripts, transparent images, media and
  surrogates), served through per-session web-accessible URLs
- Procedural cosmetic filters (`:has-text`, `:upward`, `:matches-css`, `:min-text-length`,
  `:xpath`, procedural `:has()` / `:not()`, `:remove()`, `:style()`, `:remove-attr()`,
  `:remove-class()`): ≈17,000 site-specific selectors, run by a content script injected only on
  sites that have them
- Incremental content-script sync: toggling a list or pausing a site updates only what changed

## v0.4: The differentiators
- ✅ **Request log:** per-tab timeline that names the filter and list behind each block, replacement
  or exception. Requests are observed with non-blocking `webRequest` and paired with the browser’s
  rule matches by a local DNR condition matcher; the compiler ships each rule’s source filter.
  Session storage only, cleared with the tab
- ✅ **Fix this site:** bisects the hosts Velum blocked on the page, element hiding and scriptlets
  with tab-scoped test rules, confirms the culprit and keeps it as an exception for that site only
  (dynamic `allow` rule or per-site switch), listed and undoable under Sites. Pauses and exceptions
  now outrank `$important` filters
- ✅ **Protection levels** wired to rules, per site or as the default: Relaxed blocks requests but
  never changes the page (no element hiding or scriptlets); Balanced adds both; Strict also blocks
  third-party fonts and frames; Lockdown also blocks third-party scripts. Level blocks are dynamic
  rules above every list rule and below the user’s own exceptions, and the request log names them
- ✅ **Lazy generic cosmetics:** generic selectors that start with a class or id (≈96% of them)
  are injected only when a page uses that class or id, reported by a 1.4 kB content script in
  batches as the page builds. The static stylesheet shrinks from ≈16,000 to ≈550 selectors, and
  per-site exceptions to generic filters (≈580 selectors that used to be dropped) are honoured.
  Cookie-notice lists are fully lazy, so their generic hiding also waits for auto-reject
- ✅ **Cookie banners:** automatic “reject all” through the consent-platform rules of DuckDuckGo
  Autoconsent (MPL-2.0, bundled at build time; about 1,800 rules plus heuristic detection that only
  ever rejects), injected with only the rules that can apply to each frame, then hidden by the
  Cookie notices list, whose site-specific hiding waits until auto-reject has answered. Off on
  Relaxed and paused sites; a global switch, a per-site switch and a “Fix this site” suspect
- ✅ **Element zapper:** point-and-hide from the popup. A pane over the page takes the pointer (the
  page sees no clicks), a precision slider runs from a broad selector to one that matches only the
  picked element with every match outlined, “Wider” selects the enclosing element, and generated
  class names are skipped. Hides apply at once, can be undone while picking (Ctrl+Z) and later under
  Sites, and are stored per host as user-origin hiding at every level except paused
- ✅ **Request log, part 2:** “On this page” lists the hiding rules that match elements on the page
  (yours, site-specific, procedural and generic, with element counts, the filter and its list) and
  the scriptlet calls that run, across the page’s frames. Computed on demand by a probe that changes
  nothing, with the same scopes as injection, and never stored

## v0.5: Privacy beyond blocking
- ✅ **Clean links:** strips tracking parameters (`utm_*`, `fbclid`, `gclid`, `msclkid` and
  similar) from pages and frames before they load, with dynamic redirect rules that fire only
  when such a parameter is present. Off on paused sites
- ✅ **Global Privacy Control:** sends `Sec-GPC: 1` with every request and exposes
  `navigator.globalPrivacyControl` to pages, so sites learn the user opts out of the sale and
  sharing of their data. Off on paused sites
- ✅ **Link unwrapping:** links through the click-logging redirectors of Google, YouTube, Bing,
  Yahoo, DuckDuckGo, Facebook, Messenger, Instagram, Threads, Reddit, LinkedIn, Steam, VK, Slack
  and Tumblr open the destination directly: a dynamic rule sends the navigation to a Velum page
  that decodes the destination before any request reaches the redirector, and neither stays in
  history. Google AMP viewer and AMP cache addresses go straight to the publisher’s page. The
  page has a per-session address, so sites cannot probe for Velum through it. Off on paused sites
- ✅ **Leak hardening:** turns hyperlink auditing off, so links send no `<a ping>` request when
  clicked (on by default), and can keep WebRTC behind the user's proxy (`disable_non_proxied_udp`,
  off by default since calls may fail without a proxy). Both are browser settings set through the
  `privacy` API, released rather than reversed when switched off, with a note in Settings when a
  policy or another extension controls them
- ✅ **Malicious-site warning:** opening a host on an enabled security list (URLhaus malware hosts
  and, new, phishing hosts from OpenPhish, PhishTank and IPThreat: ≈18,000 hosts) shows a Velum
  interstitial before any request reaches it, naming the list that reports it, with “Go back” and
  “Continue anyway”. The compiler writes each security list’s hosts out separately and the
  background turns them into dynamic redirect rules (the page has a per-session address). Continuing
  allows that host, with its own resources, in that tab only until the tab closes. Off on paused
  sites and with the security lists

## v0.6: Always current, fully yours
- ✅ **Filter updates between releases:** a daily GitHub Actions job compiles the current lists,
  diffs them against the latest release's snapshot and publishes one Ed25519-signed file per build
  on GitHub Pages. Velum checks daily (and on “Check now”), verifies the signature with the bundled
  public key and validates every field before applying anything: changed bundled rules are switched
  off and their replacements added as dynamic rules, within a budget that leaves room for “My
  filters”; element-hiding and scriptlet data are patched, and scriptlet calls run through code-only
  runners bundled with the package. The request carries no identifiers. An older file never
  replaces a newer one, and updates are dropped with each new release and rolled back completely
  when switched off
- ✅ **My filters:** an editor for the user's own filters in uBlock Origin and AdGuard syntax, with
  highlighting, line-by-line problems as you type (unknown options and scriptlets, invalid
  selectors, unsupported syntax) and “Test on a page”, which checks the unsaved filters against an
  open tab's requests and elements. Subscriptions to filter lists by address, refreshed daily
  (on Chromium by a short-lived offscreen document). Everything compiles with the bundled lists'
  converter into dynamic rules within a 20,000-rule budget, element hiding (lazy generic, site,
  procedural) and scriptlets through the bundled runners. User exceptions lift bundled lists too;
  the request log, page activity and “Fix this site” name My filters and each subscription
- ✅ **First-run setup:** opens on install and takes three steps: the default protection level,
  regional lists suggested from the browser's preferred languages (seven new AdGuard regional
  lists: German, French, Spanish & Portuguese, Dutch, Turkish, Japanese, Chinese, with each
  list's rule count and a warning when they would not fit the rule budget), and cookie-banner
  rejection and hiding. Choices apply together on “Finish”; it starts from the current settings
  when run again from Settings
- ✅ **Command palette:** Ctrl+K (⌘K on macOS) or “Search” in the dashboard sidebar finds sections,
  settings, protection levels, themes, filter lists, sites with their own settings and tabs with a
  request log. Switches flip in place and show their new state; sites and tabs open at their entry.
  Typing matches word starts and initials (`dpl` → “Default protection level”), ignoring case and
  accents, and the whole palette works from the keyboard
- ✅ **Backup and sync:** “Export backup” saves settings, sites (pauses, exceptions, hidden
  elements), list choices, My filters and subscriptions to a file, encrypted by default with a
  password (AES-256-GCM, PBKDF2-SHA-256 with 600,000 iterations, the header bound as associated
  data); “Restore” validates every field, shows what the file holds and replaces the current
  choices in one write, with My filters compiled on the spot. Opt-in sync through the browser
  account keeps the same snapshot in `storage.sync`, compressed and split to fit its quotas: local
  changes are pushed after a short pause, other browsers' changes are pulled once complete and
  validated like a backup, and the last writer wins. No server and no device identifiers; turning
  sync off removes Velum's data from the account

## v0.7: Smarter, calmer pages
- ✅ **Breakage hint:** when a page looks broken, the popup suggests “Fix this site” and says why:
  the site was reloaded twice within three minutes, or its scripts failed after Velum blocked some
  of its scripts or data requests (errors such as `x is not defined` count at once, others once the
  page was reloaded). A small probe in the top frame counts uncaught script errors from before the
  first page script runs; it keeps nothing on the page and hands only counts to Velum, over an
  event name picked at random before the page can listen. Signals stay in session memory and go
  with the tab; nothing is reported. Never on paused sites or where nothing was blocked; “Not now”
  quiets it for the site in that tab, and a switch in Settings turns it off
- ✅ **Site tweaks:** a new dashboard page, the popup and the command palette offer plain switches
  for popular sites (YouTube: Shorts, recommendations beside videos, end-of-video suggestions,
  comments; X: trends and “Who to follow”, Grok) and for annoyances on every site (pop-ups and
  newsletter prompts, chat widgets and “open in app” banners through their filter lists,
  notification requests through scriptlets, autoplaying video through a small content script that
  pauses media started without a click or key press). Filter tweaks are written in uBlock Origin
  syntax, compiled at build time by the parser of the user's filters (the build fails on any filter
  it cannot apply) and applied like a source of “My filters”, with the same scopes, page activity
  and “Fix this site”. Sponsored posts in feeds stay with the ad lists, which already hide them
- ✅ **Report to list maintainers:** “Report” in the element zapper (a missed ad, with the hidden
  selectors as suggested site filters), “Report it to the list’s maintainers” once “Fix this site”
  has found a blocked host, element hiding or scriptlets to blame (with the filters that blocked the
  host), and “Not dangerous? Report a mistake” on the dangerous-site warning. A Velum page shows the
  whole report first: the list (suggested ones first), the page address without its query string or
  fragment and editable, the user's description, and a preview. “Open on GitHub/GitLab” opens the
  list's own tracker (EasyList, uBlock filters, AdGuard, malware-filter) with the report filled in
  where its form allows, otherwise copied for pasting, with each tracker's own rules shown. Nothing
  leaves the browser until the user opens the tracker, and the issue is filed only if they submit it

## v0.8: Insights
- ✅ **Privacy report:** a dashboard page for the last seven days: which companies' trackers Velum
  blocked and on how many sites, the week day by day with the change from the week before, and
  estimated data and time saved. Owners come from Velum's own company map (GPL-3.0, about a
  hundred companies), since the DuckDuckGo Tracker Radar and Disconnect entity lists are
  CC BY-NC-SA; other domains are listed on their own. The request log hands over third-party
  requests blocked by ad and tracker lists; each day keeps blocked domains with request counts and
  salted hashes of the sites, never their names, for five weeks. On by default; “Clear report”,
  and switching it off deletes it. Not part of backups or sync
- ✅ **DevTools panel:** a “Velum” panel in Chromium's developer tools shows the request log of the
  inspected tab: the same timeline, filters and “On this page” view as the dashboard, updating as
  the page loads, with “Reload page” while the tab has nothing logged yet and a link to the
  dashboard. It follows the DevTools theme and keeps nothing of its own. In Firefox since v0.9

## v0.9: Reach
- ✅ **Localisation:** English and Ukrainian, following the browser's language or chosen in Settings,
  with Ukrainian plural forms. Done: the popup, “Fix this site”, the element zapper, the warning
  and link-unwrapping pages, store texts, the language switch, the dashboard (with the command
  palette), the DevTools panel and engine texts (list catalogue, site tweaks, filter lint,
  subscription, backup, sync and validation messages, request log rule labels)
- ✅ **Firefox backend using blocking `webRequest`:** Velum applies its own rules in Firefox
  instead of the browser's `declarativeNetRequest`. The same compiled rulesets, filter updates, your
  filters, pauses, exceptions, levels, clean links, link unwrapping, the malicious-site warning,
  Global Privacy Control and “Fix this site” run through one engine with Chromium's semantics, so
  ids and priorities mean the same on both browsers. No rule budget (every list you pick is on),
  response-header rules apply, and the request log and counters see exactly which rule matched.
  Checked in a real Firefox by `npm run test:e2e:firefox`
- ✅ **Firefox DevTools panel:** the “Velum” panel in Firefox's developer tools, with the same log,
  live updates and “On this page” view. Firefox gives DevTools pages only content-script APIs, so
  the panel reads the log through the background. Checked in Firefox's real toolbox by
  `npm run test:e2e:firefox`
- ✅ **Firefox: trackers hidden behind CNAME records:** a site's subdomain that is a DNS alias of
  a tracker (`metrics.news.example` → `news.tracker.example`) is checked once more under its real
  host, and blocked when a list blocks that host. Exceptions, paused sites, aliases within the same
  site and requests through a proxy are left alone; the request log shows the real host and the
  privacy report counts the tracker. A switch in Settings, on by default (`dns` permission). Checked
  in a real Firefox by `npm run test:e2e:firefox`
- ✅ **Firefox for Android:** the Firefox build runs on Android with the same engine, lists, privacy
  features, “Fix this site”, element zapper and request log. The popup fills the screen, the
  dashboard turns into a single column with a sections menu on narrow screens (narrow desktop
  windows and the DevTools panel benefit too), the request log keeps its key columns, and the
  element zapper picks with a tap and fits its panel to the screen. Sync is not offered on Android,
  where Firefox keeps extension sync storage on the device; a backup file moves choices instead
- ✅ **Managed configuration for organisations:** administrators set Velum through the browser's
  enterprise policies (`storage.managed`; Chromium checks them against `managed-schema.json`,
  Firefox reads `3rdparty.Extensions` in `policies.json`): the default level, privacy switches,
  filter lists, settings of particular sites, company filter lists, and whether users may pause
  protection, write their own filters or sync. What a policy sets is enforced and locked, marked
  “Set by your organisation” in the popup, the dashboard and the command palette; the rest stays
  the user's. Policies are laid over the user's choices when read, so removing one restores them,
  and backups and sync carry only the user's own. Invalid entries are ignored one by one and listed
  in Settings. Inert on Firefox for Android, which has no policies. Checked with real policy files in
  Chromium and Firefox by the end-to-end tests
- ✅ **Breakage regression suite:** `npm run test:breakage` loads a curated, versioned list of
  popular sites (news, video, shopping, social, search, reference, banking login pages, travel and
  government sites, Ukrainian ones among them) in plain Chromium and with Velum at the Balanced and
  Strict levels at the same time, and compares each pair: page load, visible text and layout, key
  elements, new script errors, and first-party resources blocked or failing. Findings must reproduce
  in every attempt, a site that does not load even without Velum is reported as unavailable rather
  than broken, and known issues are kept in a reviewed baseline, so only new breakage fails the run.
  The report shows every load side by side with screenshots. Runs on demand, and once a week as
  its own CI workflow, never in the regular test run
- **Store listings:** Chrome Web Store, Microsoft Edge Add-ons, Firefox Add-ons (desktop and
  Android). Prepared: the English listing, single-purpose statement, permission
  justifications and data disclosures, screenshots and promo tiles generated from the design preview
  (`npm run store:images`), notes for Firefox reviewers, and a reproducible Firefox
  build (the sources zip carries the release's list downloads and rebuilds the package file for
  file, offline). A manual workflow submits a release's packages to all three stores. Firefox Add-ons
  is live (0.9.0, desktop and Android) and its API credentials are checked by the workflow's dry run.
  Remaining: the developer accounts and the first submission in Chrome Web Store and Microsoft Edge
  Add-ons (`store/README.md`)

## v0.10: Fewer trade-offs
- ✅ **Exceptions for local apps and trusted frames:** the Strict and Lockdown levels never block
  frames, fonts or scripts between loopback origins (`localhost` and its subdomains, `127.0.0.1` to
  `127.0.0.255`, `[::1]`), so a local app on `127.0.0.1` can frame `127.0.0.2`; local pages still get
  level blocks for what leaves the machine. A frame, font or script host can be let through the level on
  one site (and its subdomains) or everywhere without lowering the level, and filter lists still apply
  to it. Offered from the popup (the hosts the level blocked on the page), from the request log on a
  level block, and from “Fix this site” when only the level blocked the culprit; listed and undoable
  under Sites, where hosts can also be added for every site. Carried by backups and sync, and set by
  organisations through managed configuration (`levelAllow`, top level and per site), locked.
  Cloudflare's check (`challenges.cloudflare.com`) is always let through, as sites behind it would
  never open
- ✅ **About Velum:** the end of Settings shows the version and licence with links to the source,
  issues, privacy policy and licence text; the manifest's `homepage_url` points browsers' extension
  lists to the repository

## v0.11: Pauses that end by themselves
- ✅ **Temporary pause:** pause a site for 10 minutes, an hour or until its tab closes; protection comes back
  by itself, at the latest when the browser quits. Not part of backups and sync
- ✅ **Reliability:** a failed or incomplete sync no longer loses settings; a paused site's first requests
  are never blocked; sites under shared suffixes (`kyiv.ua`, `github.io`) are told apart; the request log
  stays within Chromium's rule-match quota; Firefox counters show every block and nothing else

## v0.12: Easier to move in, clearer about banners
- ✅ **Import from uBlock Origin:** its backup file adds the user's filters, lists and trusted sites to
  Velum, with a preview of what is added and what is left out (dynamic filtering, single trusted pages)
- ✅ **Subscriptions refresh in the background on Firefox:** once a day, as on Chromium, instead of only when
  My filters is opened
- ✅ **Cookie banners in the request log:** “On this page” says what happened to the page's banner and in which
  consent platform: rejected, only hidden, not rejected, or no banner shown. Automatic rejection can be switched
  off for the site from there. Kept in session memory for the open page only

## v0.13: Ad tabs close by themselves
- ✅ **Ad tabs:** `$popup` filters of the bundled lists, My filters and subscriptions apply. A tab that a page opens
  to a listed address is closed, also when it starts blank or reaches the ad through a redirect; links the user
  clicked, paused sites and allowed hosts are left alone. The request log of the page names the filter, and “Fix
  this site” can let the host through
- ✅ **Ad tabs in filter updates:** the daily signed update carries `$popup` filters too, so tabs of new ad domains are
  closed without waiting for a release
- ✅ **Lighter popup:** it loads a quarter less script

## v0.14: Nothing slips through
Fixes:
- ✅ **Subdomains:** the popup shows the pause and the level a page inherits from its parent site, names that site,
  and changes them there. A policy for a site also holds on its subdomains
- ✅ **Filter updates for earlier releases:** the daily job publishes an update for each release still in use, not
  only the latest, and runs right after a release, so nobody waits for a store review without fresh filters
- ✅ **Private windows are not counted:** what Velum blocks in a private window stays out of the privacy report and the
  lifetime counters, which are kept on disk
- ✅ **More scriptlets:** more than 99% of the lists' scriptlet filters run, against about 96% before. uBlock Origin's
  `trusted-*` scriptlets, `rpnt` and `nobab` work, and about 250 filters with named arguments, which loaded but did
  nothing, now do what they say

New:
- ✅ **ClickFix protection:** a page that puts a command into the clipboard to have it pasted into a terminal is
  stopped, and a notice shows what it tried to copy
- ✅ **Keyboard shortcuts and a right-click menu:** open the popup, hide an element, pause the site, open the request log
- ✅ **Cookie banners per site** in the popup; where they are switched off, the banner is left to the user
- ✅ **HTML filters in Firefox** (`##^`): elements are removed from the page before the browser reads it
- ✅ **Eight more interface languages:** German, French, Spanish, Portuguese (Brazil), Dutch, Turkish, Japanese and
  Simplified Chinese

## v0.15: Fixes within hours
- ✅ **The rest of uBlock Origin's default lists:** Quick fixes, Unbreak and Badware risks, on by default. Filters that
  Unbreak cancels in other lists (`$badfilter`) are taken out of them, and scam and fake-download sites get the
  dangerous-site warning. The import from uBlock Origin switches on the matching lists
- ✅ **Room for them:** plain IP addresses of the malware list share one rule instead of about 1,900, so the lists that are on
  by default use ≈26,000 rules, against ≈25,000 before
- ✅ **`from=` in filters:** uBlock Origin's other name for `domain=` works in the bundled lists, My filters and
  subscriptions
- ✅ **More scriptlets:** six that Quick fixes needs, among them those that edit a site's JSON data by uBlock Origin's
  queries; about 60 of the lists' 14,900 scriptlet filters are still skipped
- ✅ **Scriptlets for the frames inside a site** (`example.com>>`): some 60 of uBlock Origin's filters for the video
  players and chats that about 100 streaming sites embed run in those frames, whatever address they come from. The form
  also works in My filters and subscriptions
- ✅ **Scriptlets that were missing on large sites:** an exception for generic filters on a site also switched off the
  site's own scriptlets in other lists; about 130 are back, among them those for Facebook, X, TikTok and Reddit
- ✅ **More tracking redirects skipped:** about 240 redirectors of newsletters, shops and affiliate networks that
  uBlock Origin's lists name (`$urlskip`), beside the 13 Velum knows itself
- ✅ **Filters that edit responses in Firefox** (`$replace`), such as those uBlock Origin's lists use on YouTube, and
  stand-ins only for requests that are blocked anyway (`$redirect-rule`); sites can be excepted from CNAME uncloaking
  (`$cname`). They work in the bundled lists and My filters
- ✅ **Filter updates every 6 hours** instead of once a day
- ✅ **Accessibility checks:** every page is tested against WCAG 2.2 AA in light and dark (axe-core). Small grey text and
  green, amber and red labels are easier to read, and the keyboard focus ring is clearly visible
- ✅ **Translations ready for review:** `npm run i18n:sheets` writes every text beside its English for native speakers,
  with questions about the doubtful ones. Punctuation in French no longer wraps to a line of its own
- ✅ **Request log:** when one filter stops several requests at the same moment, each of them names it

## Later
- Safari (macOS and iOS), which needs an Xcode build and an Apple developer account
