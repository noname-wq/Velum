<div align="center">

<img src="assets/logo.svg" width="96" alt="Velum logo">

# Velum

**A calm, fast, privacy-first blocker for ads, trackers and annoyances.**

[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-5b45d6)](LICENSE)
![Manifest V3](https://img.shields.io/badge/Manifest-V3-5b45d6)
![Chromium](https://img.shields.io/badge/Chromium-137%2B-4a2fc4)
![Firefox](https://img.shields.io/badge/Firefox-128%2B-4a2fc4)
![Status](https://img.shields.io/badge/status-alpha-orange)

<img src="docs/screenshots/popup-light.png" width="300" alt="Velum popup, light theme">
&nbsp;&nbsp;
<img src="docs/screenshots/popup-dark.png" width="300" alt="Velum popup, dark theme">

</div>

---

Velum is a modern content blocker built for Manifest V3. It pairs the community filter lists you
already trust with an interface people actually enjoy using. You can see what was blocked, pause a
site in one click and choose how strict each site should be, without learning filter syntax.

## Highlights

- **Native-speed blocking.** Filter lists are compiled at build time into Chromium's
  `declarativeNetRequest` rules, so the browser does the matching itself, with no extension
  code on the request path. In Firefox, Velum's own indexed engine applies the same rules through
  blocking `webRequest`, with no rule budget.
- **Lean rulesets.** A rule optimiser folds host-only filters into shared `requestDomains`
  rules. The twenty-two bundled lists compile to ≈46,000 rules; the lists enabled by default use
  ≈26,000, under Chromium's guaranteed per-extension quota.
- **Lean element hiding.** Generic cosmetic filters are applied lazily: a tiny content script
  reports the classes and ids a page actually uses, and only the matching selectors are injected
  (about 400 of EasyList’s 13,600 generic selectors remain in a precompiled stylesheet). That keeps
  style recalculation cheap and lets per-site exceptions (`site#@#.ad`) lift a generic filter on one
  site while it still applies everywhere else. All hiding uses user-origin styles that pages
  cannot override. Procedural filters (`:has-text`, `:upward`, `:remove()`, …)
  run in a small content script that is injected only on sites that have them.
- **Scriptlets and redirects.** The lists’ ≈47,000 site scriptlets (`+js(…)`) defuse video ads,
  anti-adblock walls and trackers from inside the page, before the page’s own scripts run. uBlock Origin’s
  own scriptlets and argument forms are translated, its `trusted-*` ones included, so more than 99% of the
  lists’ scriptlet filters run. Requests that pages depend on are answered with harmless stand-ins
  (`$redirect`) instead of failing.
- **HTML filters in Firefox.** Filters that take elements out of a page before the browser reads it (`##^`),
  such as an anti-adblock script written into the page itself, work in Firefox, from the bundled lists and
  your own. The rest of the page reaches the browser byte for byte as the site sent it. Filters that change
  the text of a page, a script or an answer to one (`$replace`) work there too.
- **Ad tabs closed.** A tab that a page opens to an address on a pop-up filter (`$popup`) is closed,
  even when it starts blank or passes through a redirect first. Links you click yourself are never
  closed. The page’s request log shows what was closed and by which filter.
- **Protection levels.** Choose how strict Velum is, by default or per site: **Relaxed** blocks
  requests but never changes the page, **Balanced** also hides leftovers and runs scriptlets,
  **Strict** also blocks third-party fonts and frames, **Lockdown** also blocks third-party scripts.
  A frame, font or script host the level should let through can be allowed on one site or everywhere,
  from the popup, the request log, “Fix this site” or Sites, without lowering the level; filter lists
  still apply to it. Local apps (`localhost`, `127.0.0.x`, `[::1]`) never get level blocks between
  themselves, and Cloudflare’s check (`challenges.cloudflare.com`, the “Just a moment…” page) is
  always let through, because sites behind it would never open. Pause protection on any site from the popup: for 10 minutes, an hour, until the tab
  closes, or until you turn it back on. A pause or a level set for a site covers its subdomains; the popup
  says which site it comes from.
- **Cookie banners answered with “reject all”.** On sites that use a known consent platform
  (OneTrust, Cookiebot, Didomi, Quantcast, Usercentrics, Sourcepoint, TrustArc and about 2,100
  others), Velum clicks “reject all” or calls the platform’s own opt-out, then hides whatever is
  left. It never accepts. Rules ship inside the extension; turn it off globally, or for one site from the
  popup, which then leaves that site's banner to you.
- **Clean links and Global Privacy Control.** Tracking tags such as `utm_source`, `fbclid` and
  `gclid` are stripped from page addresses before the page loads, and every request carries the
  Global Privacy Control signal (`Sec-GPC: 1`, `navigator.globalPrivacyControl`), which sites in
  some jurisdictions must honour as an opt-out of the sale or sharing of your data. Both are on by
  default and can be switched off in Settings.
- **Leak protection.** Links no longer send hidden “ping” requests when clicked, and WebRTC can be
  kept behind your proxy so it cannot reveal your IP address. Both are browser settings that
  Velum sets for you and hands back when switched off.
- **Dangerous-site warning.** Opening a site known for malware, phishing or scams (URLhaus, OpenPhish,
  PhishTank, uBlock Origin’s Badware risks) shows a Velum warning page before anything is requested from it, with “Go back” and,
  under Details, “Continue anyway” for that tab only. Requests from other pages to those sites are
  blocked silently.
- **Clipboard trap (ClickFix) protection.** Fake “I’m not a robot” pages put a command on your clipboard and
  ask you to paste it into Windows Run or a terminal. Velum keeps text that looks like such a command out of
  the clipboard and shows you what the page tried to copy. The patterns come from “uBlock filters”, which
  leave out well-known sites and developer pages that offer real commands.
- **Skip tracking redirects.** Links from search results and social networks that pass through a
  click-logging redirect (`google.com/url`, `l.facebook.com/l.php`, `out.reddit.com` and a dozen
  others) open the destination directly, before the redirect is ever requested, and AMP links
  open the publisher’s own page.
- **Fix this site.** When a page breaks, Velum reloads it a few times with parts of its protection
  switched off, asks whether it works, and narrows the cause down to one blocked host, element
  hiding, scriptlets or cookie auto-reject. The fix is an exception for that site only, which you can undo any time.
  When a page looks broken (you keep reloading it, or its scripts fail after Velum blocked some of
  them), the popup suggests it on its own. That judgement is made on your device and never reported.
- **Element zapper.** Point at anything on a page and hide it. A precision slider moves from a
  broad selector (every matching ad slot) to one that matches only the element you picked, with
  the matches outlined live; “Wider” selects the enclosing element. Each hide can be undone while
  the zapper is open, and later under Sites. The page never sees your clicks while you pick.
- **Report to the lists’ maintainers.** After hiding a missed ad, once “Fix this site” finds the
  filter that breaks a page, or on a site wrongly flagged as dangerous, Velum drafts an issue for the
  list that should change: the page address without its query string, the filters involved and your
  description, all shown and editable first. It then opens the list’s own tracker with the report
  filled in; you file it there, or not. Velum sends nothing itself.
- **Site tweaks.** Plain switches for distractions the ad lists leave alone: Shorts,
  recommendations, end screens and comments on YouTube, trends, “Who to follow” and Grok on X, and
  on every site pop-ups and newsletter prompts, chat widgets, “open in app” banners, notification
  requests and autoplaying video. Sites you visit show their tweaks in the popup.
- **Privacy report.** A weekly view of which companies tried to follow you and on how many sites:
  the trackers Velum blocked, grouped by owner with Velum's own GPL-licensed company map, with the
  week day by day, the change from the week before and an estimate of data and time saved.
  Counted and kept on your device for five weeks, with the sites you visited only as salted
  hashes; switch it off or clear it at any time.
- **Request log that explains *why*.** A per-tab timeline of every request, with the exact filter
  and list behind each block, replacement or exception, plus what Velum does on the page itself:
  the hiding rules that match elements (with how many, the filter and its list) and the scriptlets
  that run, in the page and its frames. Also a “Velum” panel in Chromium's developer tools, for the
  inspected tab. It lives in memory only and is cleared when the tab closes.
- **Filter updates between releases.** Every 6 hours Velum fetches a small signed file with the list
  changes since its release and applies it only after checking the Ed25519 signature: new and
  changed network rules as dynamic rules, element-hiding and scriptlet data in place. Scriptlet code
  always comes from the package. The download carries no identifiers; switch it off in Settings.
- **My filters and subscriptions.** Write your own filters in uBlock Origin or AdGuard syntax
  (network, element hiding, procedural, scriptlets, exceptions) in an editor that highlights them,
  reports every line it cannot apply as you type, and tests them on an open tab before you save.
  Subscribe to any filter list by address; subscriptions are downloaded once a day. Your filters
  run through the same converter as the bundled lists and become native rules, and your exceptions
  (`site#@#.ad`, `@@||site^$elemhide`) also lift what the bundled lists do.
- **Set up in three steps.** On first run, pick a protection level, take the regional lists
  suggested from your browser's languages, and choose how cookie banners are handled. Run it
  again any time from Settings.
- **Bring your setup from uBlock Origin.** Import its backup file in Settings: your filters, the lists
  you use and your trusted sites are added to what you already have. You see what will be added, and
  what Velum cannot take over (dynamic filtering rules, single trusted pages), before anything changes.
- **Everything one keystroke away.** Press Ctrl+K (⌘K on macOS) in the dashboard to find any
  setting, filter list, site or open tab and switch it or jump to it without leaving the keyboard. On any
  page, Alt+Shift+V opens the popup, Alt+Shift+Z starts the element zapper and Alt+Shift+P pauses or resumes
  the site; the right-click menu has the same actions and the request log. Change the keys in your browser,
  and hide the menu in Settings.
- **Your language.** English, Ukrainian, German, French, Spanish, Portuguese (Brazil), Dutch, Turkish,
  Japanese and Simplified Chinese, following the browser or set in Settings.
- **Your setup, backed up and in sync.** Export everything you chose to a password-encrypted file
  and restore it anywhere, or turn on sync to keep every browser on your account the same. No Velum
  server, no identifiers; turning sync off removes the data from your account.
- **Ready for organisations.** Administrators set Velum through the browser's own policies (Chrome,
  Edge and other Chromium browsers, and Firefox): the default protection level, lists, privacy
  switches, sites to pause or protect, company filter lists, and whether users may pause
  protection, write their own filters or sync. What a policy sets is locked and marked “Set by your
  organisation”; everything else stays the user's. See [For organisations](#for-organisations).
- **Private windows left out of the statistics.** If you allow Velum in private windows, it counts nothing that
  happens there: neither the privacy report nor the lifetime counters. Only choices you make there yourself,
  such as pausing a site for good, are kept.
- **Honest by default.** No telemetry, no accounts, no “acceptable ads”, no self-promotion.

## Screenshots

| Overview | Filter lists |
| --- | --- |
| ![Overview](docs/screenshots/dashboard-overview.png) | ![Filter lists](docs/screenshots/dashboard-lists.png) |

| First-run setup | Request log |
| --- | --- |
| ![First-run setup](docs/screenshots/dashboard-welcome.png) | ![Request log](docs/screenshots/dashboard-request-log.png) |

| Privacy report | DevTools panel |
| --- | --- |
| ![Privacy report](docs/screenshots/dashboard-insights.png) | ![Request log in DevTools](docs/screenshots/devtools-panel.png) |

## Comparison

| | uBlock Origin Lite | AdGuard | **Velum** |
| --- | :---: | :---: | :---: |
| Polished, modern interface | – | ◐ | ✓ |
| Per-site pause and protection levels | ◐ | ◐ | ✓ |
| Rule budget shown to the user | – | – | ✓ |
| Scriptlets and `$redirect` resources | ✓ | ✓ | ✓ |
| “Fix this site” assistant | – | – | ✓ |
| Cookie banners: hide | ✓ | ✓ | ✓ |
| Cookie banners: automatic “reject all” | – | – | ✓ |
| Request log explaining *why* | – | ✓ | ✓ |
| Your own filters and list subscriptions | – | ✓ | ✓ |
| Telemetry, upsell or acceptable ads | None | Upsell | None |

## Bundled filter lists

| Category | Lists | Default |
| --- | --- | :---: |
| Ads | EasyList · uBlock filters · uBlock filters – Quick fixes · uBlock filters – Unbreak · Peter Lowe’s list | On |
| Privacy | EasyPrivacy · uBlock filters – Privacy | On |
| Security | Malicious URL Blocklist (URLhaus) · Phishing URL Blocklist · uBlock filters – Badware risks | On |
| Annoyances | Cookie notices · Pop-ups & newsletters | On |
| Annoyances | “Open in app” banners · Chat & social widgets | Off |
| Regional | Ukrainian, German, French, Spanish & Portuguese, Dutch, Turkish, Japanese, Chinese (AdGuard) | Off; suggested from the browser's languages on first run |

Lists are maintained by their respective authors and remain under their own licences.

## Installation

**Firefox 128+ and Firefox for Android 128+:** install Velum from
[Firefox Add-ons](https://addons.mozilla.org/firefox/addon/velum/). In Firefox, Velum filters requests
itself with blocking `webRequest` instead of the browser's `declarativeNetRequest`: the same rules
and features, with no limit on how many lists are on. On Android, the popup opens from the main
menu under **Extensions › Velum**; the dashboard is under **Add-ons › Velum › Settings**.

**Chrome, Edge and other Chromium browsers:** not yet in the Chrome Web Store or Microsoft Edge
Add-ons (the submissions are prepared in [`store/`](store/README.md)). Until then, load it unpacked:

1. Build it (see [Development](#development)).
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked** and select
   `.output/chrome-mv3`.

### From source in Firefox

To run a local build, use `npm run build:firefox`, open `about:debugging#/runtime/this-firefox`,
click **Load Temporary Add-on…** and select `.output/firefox-mv2/manifest.json`. On Firefox for
Android, with a phone connected over USB debugging (and remote debugging on in Firefox's settings),
run `npx web-ext run -t firefox-android -s .output/firefox-mv2 --adb-device <device id>`.

## For organisations

Velum reads a policy from the browser's managed storage (`storage.managed`). Whatever the policy
sets is enforced and shown locked, with the note “Set by your organisation”, in the popup, the
dashboard and the command palette; everything else stays the user's to choose. The user's own
choices are kept underneath, so removing the policy brings them back, and backups and sync never
carry the policy. Settings lists policy entries that were ignored because they are not valid.

| Key | Value | Effect |
| --- | --- | --- |
| `settings` | `defaultProfile` (`relaxed`, `balanced`, `strict`, `lockdown`) and the switches `autoReject`, `cleanLinks`, `unwrapLinks`, `gpc`, `uncloakCname` (Firefox), `blockPings`, `webrtcProxyOnly`, `clipboardGuard`, `filterUpdates`, `breakageHint`, `privacyReport`, `showBadgeCount` (`true` / `false`) | Each key given is set and locked |
| `lists` | `{ "<list id>": true \| false }`, ids as in [`catalog.ts`](src/lists/catalog.ts) | Lists switched on or off and locked; other lists stay the user's |
| `sites` | `{ "<host>": { "enabled", "profile", "cosmetics", "scriptlets", "autoReject", "levelAllow" } }` | Per-site settings set and locked, for the site and its subdomains; `enabled: false` pauses protection there; `levelAllow` lists hosts the Strict and Lockdown levels let through on the site |
| `levelAllow` | Up to 500 hosts | Frames, fonts and scripts from these hosts (subdomains included) are never blocked by the Strict and Lockdown levels; added to the user's own and locked |
| `allowPause` | `false` | Protection cannot be paused on any site; pauses the user made are ignored |
| `allowCustomFilters` | `false` | My filters and the user's own subscriptions are off and cannot be changed |
| `subscriptions` | Up to 20 `http`/`https` addresses of filter lists | Subscribed for every user, always on, cannot be removed; scriptlets in them may not use `trusted-*` |
| `allowSync` | `false` | Sync through the browser account is off and cannot be turned on (data already in the account is left alone) |

An example policy:

```json
{
  "settings": { "defaultProfile": "strict", "gpc": true, "filterUpdates": true },
  "lists": { "adguard-cookies": true },
  "sites": { "intranet.example.com": { "enabled": false } },
  "allowPause": false,
  "allowSync": false,
  "subscriptions": ["https://filters.example.com/company.txt"]
}
```

**Chrome, Edge and other Chromium browsers** check the policy against
[`managed-schema.json`](public/managed-schema.json) and apply changes while running. Put it under
`3rdparty.extensions.<extension id>`, for example in `/etc/opt/chrome/policies/managed/velum.json` on
Linux (`/etc/chromium/policies/managed/` for Chromium):

```json
{ "3rdparty": { "extensions": { "<extension id>": { "settings": { "defaultProfile": "strict" } } } } }
```

On Windows the same values go under
`HKLM\Software\Policies\Google\Chrome\3rdparty\extensions\<extension id>\policy` (Edge:
`Microsoft\Edge`), and the Google Admin console takes the policy object as JSON in the app's settings.
The extension id is shown at `chrome://extensions`.

**Firefox** reads it from `3rdparty.Extensions["velum@velum.dev"]` in `policies.json` (in the
`distribution` folder of the Firefox installation, or `/etc/firefox/policies/` on Linux) when it
starts:

```json
{ "policies": { "3rdparty": { "Extensions": { "velum@velum.dev": { "allowSync": false } } } } }
```

Firefox for Android has no enterprise policies, so Velum there is never managed.

## Development

**Requirements:** Node.js 24.22.1+ (or 26.12.1+) and npm. Chromium for end-to-end tests is installed by Playwright.

```bash
npm install
npm run dev            # compile lists, launch Chromium with the extension, hot reload
npm run build          # production build → .output/chrome-mv3
npm run check          # svelte-check + TypeScript
npm test               # unit tests (Vitest)
npm run test:e2e       # end-to-end tests in real Chromium (Playwright; run `npm run build` first)
npm run test:e2e:firefox  # end-to-end check in real Firefox (WebDriver BiDi; run `npm run build:firefox` first)
npm run test:breakage  # breakage regression suite on live top sites (network; run `npm run build` first)
```

**Breakage regression suite.** `npm run test:breakage` loads every site in
`tests/breakage/sites.json` (news, video, shopping, social, search, reference, banking login pages,
travel and government sites, Ukrainian ones among them) in plain Chromium and with Velum, side by
side, and compares the two loads: whether the page loaded, how much visible text and layout it kept,
whether its key elements are visible, new script errors, and first-party resources that were blocked
or failed. A finding counts only when it reproduces in every attempt; a site that does not load even
without Velum is reported as *unavailable*, never as broken (some sites refuse headless browsers
with HTTP 403; `--headed` runs visible windows instead). Findings are checked against the known
issues in `tests/breakage/baseline.json`, and the run fails only when a site is newly broken. The
report (`breakage-report/report.html` and `report.md`, with screenshots of every load) is
git-ignored. Options: `--strict` (also the Strict level), `--sites bbc,youtube`, `--category news`,
`--attempts 3`, `--concurrency 4`, `--headed`, and `--update-baseline` to accept the current findings.
The suite needs the network and live sites, so it is not part of `npm test` or `npm run test:e2e`
(which run an offline self-check of it); in CI, the *Breakage suite* workflow
(`.github/workflows/breakage.yml`) runs it once a week with `--strict`, or when started by hand, with
up to three attempts per site, and uploads the report as an artifact.

| Script | Purpose |
| --- | --- |
| `npm run lists` | Download (cached for 24 h) and compile filter lists |
| `npm run lists:refresh` | Same, ignoring the download cache |
| `npm run screenshots` | Regenerate the images in `docs/screenshots` |
| `npm run store:images` | Regenerate the store screenshots and promo tiles in `store/images` (build first) |
| `npm run build:firefox:offline` | Firefox build from the cached list downloads only (how Firefox Add-ons reviewers rebuild the package) |
| `npm run test:breakage -- --strict` | Breakage regression suite on live sites, Balanced and Strict (see above) |
| `npm run dev:firefox` · `build:firefox` | Firefox variants |
| `npm run zip` | Store-ready archive |
| `npx tsx scripts/updates.ts keygen` | Create the filter-update signing key pair (the private key is written outside the repository) |
| `npx tsx scripts/updates.ts snapshot --out=<file>` | Snapshot of the compiled lists, published with each release |
| `npx tsx scripts/updates.ts diff --baseline=<file> --out=<dir>` | Signed update for a release, from the lists compiled now |

**Continuous integration.** `.github/workflows/ci.yml` runs the type check, the unit tests, both builds and
the end-to-end tests in Chromium and Firefox on every push to `main` and every pull request.

**Releases and filter updates.** Pushing a `v*` tag runs `.github/workflows/release.yml`, which
compiles the lists once and publishes the Chrome and Firefox packages together with
`baseline.json.gz`, the snapshot filter updates are diffed against. `.github/workflows/filter-updates.yml`
then publishes the signed updates to GitHub Pages every 6 hours and right after a release: one file for each
release still in use (replaced less than 60 days ago; at least three, at most ten), each compiled with that
release's own code (`scripts/publish-updates.ts`). It needs
**Settings → Pages → Source: GitHub Actions** and the private key from `keygen` as the repository
secret `VELUM_UPDATE_KEY`; the matching public key is `keys/filter-updates.pub`.

**Store submissions.** The English listing, permission and privacy answers,
images and the notes for Firefox Add-ons reviewers are in [`store/`](store/README.md). After a
release, the manual *Publish to stores* workflow (`.github/workflows/publish.yml`) submits its
packages to the Chrome Web Store, Microsoft Edge Add-ons and Firefox Add-ons with the store keys
kept as repository secrets.

**Design preview.** Serve `.output/chrome-mv3` with any static server and open `popup.html` or
`dashboard.html`. Outside the extension the UI switches to demo data and `localStorage`.

### Architecture

```
scripts/build-lists.ts     catalogue → download → preprocess (!#if, !#include)
                           → network filters → DNR converter → optimiser → public/rulesets/*.json
                             (source filter per rule → public/sources/*.json, for the request log)
                             ($popup filters → public/popups/*.json, security-list hosts → public/threats/*.json)
                             ($redirect targets → public/redirects/*, $urlskip filters → public/skips/*.json)
                           → cosmetic filters → public/cosmetic/*.css (static generic),
                             *.generic.json (lazy generic + site exceptions), *.json (per-site),
                             *.procedural.json (per-site procedural)
                           → scriptlets → public/scriptlets/<list>/<scriptlet>.js (per-site tables),
                             public/scriptlets/<list>.frames.json (calls for the frames inside a site),
                             public/scriptlets/lib/<scriptlet>.js (code-only runners for calls that come as data)
                           → HTML filters → public/html/*.json (Firefox builds only)
                           → $replace, $redirect-rule, $cname → public/modifiers/*.json (Firefox builds only)
                           → build id (a hash of every generated file)
scripts/updates.ts         release snapshot + today's lists → diff → signed <buildId>.json
scripts/publish-updates.ts the same for every release still in use, each with its own code
scripts/scriptlets/*.js    Velum's own scriptlets, for uBlock Origin ones the library lacks
entrypoints/background.ts  starts the webRequest engine first (Firefox), enables rulesets within
                           budget, registers generic CSS and main-world scriptlets, injects lazy generic CSS for the classes and ids pages
                           report, per-site CSS and procedural filters on navigation,
                           injects cookie auto-reject, records the per-tab request log,
                           runs “Fix this site” tests, keeps statistics and the privacy report
entrypoints/generic.ts     reports the classes and ids a frame uses (lazy generic hiding)
entrypoints/procedural.ts  procedural cosmetic filtering, injected only where needed
entrypoints/auto-reject.ts cookie-banner “reject all” (Autoconsent), injected with the rules that
                           can apply to the frame
entrypoints/gpc.ts         exposes navigator.globalPrivacyControl (main world, every frame)
entrypoints/unwrap         decodes a tracking redirect and opens its destination
entrypoints/warning        malicious-site warning (“Go back”, “Continue anyway”)
entrypoints/zapper.ts      element zapper (point-and-hide picker), injected from the popup
entrypoints/autoplay.ts    “Stop autoplaying video” tweak: pauses media the page starts on its own
entrypoints/activity.ts    page activity probe for the request log, injected only on request
entrypoints/breakage-*.ts  breakage hint: counts the top frame's script errors (main world) and
                           relays the counts (isolated world); not on paused sites
entrypoints/devtools*      DevTools page and “Velum” panel: the inspected tab's request log
entrypoints/offscreen      compiles subscribed lists for the background (hidden page, opened briefly)
entrypoints/popup          per-site controls, live counters, “Fix this site”, element zapper
entrypoints/dashboard      overview, privacy report, filter lists, site tweaks, sites, my filters,
                           request log, settings, command palette
src/engine                 network rules (DNR on Chromium, Velum's blocking webRequest engine on
                           Firefox, one API: net.ts), ruleset budget, cosmetic, procedural and scriptlet engines,
                           cookie auto-reject (rule selection, page snippets),
                           HTML filters (Firefox: elements cut out of the page's response),
                           modifiers (Firefox: $replace edits responses, $redirect-rule, $cname),
                           request log (recorder, rule matcher, attribution, page activity),
                           “Fix this site” (bisection, test and site exceptions),
                           breakage hint (reloads and script errors → “Fix this site”),
                           element zapper (selector candidates, the user's hiding rules),
                           reports to list maintainers (issue text, tracker addresses),
                           privacy report (blocked trackers by day, domain and hashed site),
                           privacy rules (clean links, link unwrapping, Global Privacy Control),
                           leak hardening (hyperlink auditing, WebRTC through the privacy API),
                           pop-up filters (tabs that pages open to ads),
                           malicious-site warning (security-list hosts → warning page),
                           filter updates (signature check, validation, rule budget, rollback),
                           the user's filters (parser and lint, compiler, rule budget, lookups),
                           site tweaks (compiled filter tweaks as sources, script tweaks),
                           quick actions (keyboard shortcuts, right-click menu)
src/ui                     design tokens and shared Svelte components
```

**Stack:** [WXT](https://wxt.dev) · TypeScript · Svelte 5 · Tailwind CSS v4 ·
[`@adguard/dnr-converter`](https://www.npmjs.com/package/@adguard/dnr-converter) ·
[`@adguard/scriptlets`](https://www.npmjs.com/package/@adguard/scriptlets) ·
[`@duckduckgo/autoconsent`](https://www.npmjs.com/package/@duckduckgo/autoconsent) · Vitest · Playwright.

**How the request log names rules.** Chromium reports which rules matched in a tab
(`getMatchedRules`) but not which request each match belongs to. Velum observes requests with
non-blocking `webRequest` events, then checks the reported rules against each blocked, replaced or
excepted request with a local DNR condition matcher and pairs them. The compiler keeps the source
filter of every rule (`public/sources/`), so the log shows the filter as written in the list, even
for rules merged from thousands of `||host^` filters. When a match cannot be confirmed against the
URL, the log pairs it by time and marks it as a best match. Chromium limits these reads to 20 in ten
minutes, so Velum paces them: when many pages load in a row, a block may show up to about a minute
before the filter behind it. In Firefox, Velum's own engine reports
the matches the same way, so the log works identically.

**How the request log shows page activity.** “On this page” is computed when you open it (or
scan again), never in the background; only cookie banners are noted as they are answered, in memory for the open page. For each frame of the tab, Velum works out the hiding rules
and scriptlets that apply with the same scopes and lookups it uses to inject them: site-specific,
procedural, static and lazy generic selectors, your own hidden elements, and the scriptlet calls in
the generated files registered for the frame’s host (read from their data lines, not run) or injected
because of the page the frame is in. A small
probe injected into each frame reports the classes and ids it uses, to resolve lazy generic
hiding, and counts the elements each rule matches; only rules that match something are listed.
The probe changes nothing on the page, and the result is shown and dropped.

**How “Fix this site” works.** The suspects are the hosts Velum blocked or replaced on the page
(from the request log), element hiding, scriptlets and cookie auto-reject. The first test reloads the page with all of
Velum off; if it still breaks, Velum is not the cause. Each further test switches off half of the
remaining suspects, so a page with a dozen suspects takes about five reloads. Tests are scoped to
the tab with session rules (`tabIds`) and never change your settings. A confirmed request host
becomes a dynamic `allow` rule limited to the site (`initiatorDomains`); element hiding,
scriptlets or cookie auto-reject are turned off for the site only. Pauses and exceptions use a priority above every
filter-list rule, including `$important` ones.

**How protection levels map to rules.** Filter lists are static rulesets that Chromium enables
for the whole browser, so a level cannot switch a list off for one site. Levels instead change what
Velum adds on top: Relaxed leaves out element hiding and scriptlets (their content-script
registrations exclude the site, or include only the stricter sites when Relaxed is the default);
Strict and Lockdown add dynamic third-party block rules, scoped with `initiatorDomains` or
`excludedInitiatorDomains`; hosts the user lets through are `excludedRequestDomains` on them (a site with
exceptions of its own gets its own rule), and a separate rule for loopback pages spares loopback requests.
Cloudflare’s check host is excluded from all of them (`CHECK_DOMAINS` in `levels-core.ts`).

**How scriptlets run.** The compiler writes one self-contained script per list and scriptlet
(sharded for large lists), each with its own table of sites and arguments. The background registers
them in the page’s main world at `document_start`, matched only on the sites that use them, so the
browser runs them before any page script and a page loads only the scriptlets it needs. Sites given
as `name.*` cannot be expressed as match patterns; for those, the same script is injected when the
navigation commits. Filters for the frames inside a site (`example.com>>##+js(…)`: every frame of a page
of that site, whatever its own address, but not the page) are looked up when a frame’s navigation commits, by the
page in the address bar, and only the scriptlets the frame needs are injected; frames elsewhere load nothing
for them. They run only where scriptlets are on for both the page’s site and the frame’s own host. Exceptions (`#@#+js(…)`, `$document`, `$elemhide`, `$jsinject`) are honoured
across lists, and `trusted-*` scriptlets are accepted only from uBlock Origin and AdGuard lists.
The code is AdGuard’s scriptlet library, which takes arguments by position; uBlock Origin’s named arguments
and scriptlet names are translated to it at compile time (`src/engine/scriptlet-calls.ts`). A call that
cannot be carried over exactly is skipped and counted, never run with a different meaning. Three scriptlets
the library lacks are Velum’s own (`scripts/scriptlets/`).

**How HTML filters work (Firefox).** Firefox lets an extension read a response before the page does. On a site
with HTML filters, Velum holds the page until it has arrived, finds its tags in the original bytes and parses
a copy with every start tag numbered, only to run the selectors. The matched elements are cut out of the
original by their position; nothing is written out again, so the rest, the encoding included, stays as the
server sent it. If the two readings ever disagree about an element, it stays. Only complete HTML pages up to
8 MB that arrive within 15 seconds are filtered; anything else passes untouched. The filters follow the scope
of element hiding (not at Relaxed, not on paused sites), and “On this page” lists what was removed.

**How cookie auto-reject works.** Velum uses the consent-platform rules of DuckDuckGo’s
[Autoconsent](https://github.com/duckduckgo/autoconsent) (MPL-2.0), copied into the package at build
time; they are never fetched at runtime. When a page commits on a site where auto-reject is on
(not Relaxed, not paused, not switched off for the site), the background picks the rules that can
apply to the frame (generic rules plus those whose URL pattern matches; a subframe only when a
frame rule matches it) and injects a small content script with them. The script prehides known
banners, detects the platform, and opts out with clicks or, for a few platforms, through the
platform’s own API in the page (for example `Didomi.setUserDisagreeToAll()`). Those page steps are
predefined functions bundled with the library and chosen by id; no code is evaluated from strings.
Only “reject” is ever chosen, including by the heuristic detection of unknown banners. Then hide:
in a frame where auto-reject runs, the Cookie notices list’s hiding (site-specific and generic) waits until
auto-reject has answered the banner (or found none, after about two seconds), because a hidden
banner cannot be answered.

**How filter updates work.** Every build carries a build id, a hash of the compiled lists it
bundles. A release publishes a snapshot of those lists next to its packages. Every 6 hours, and after each
release, a workflow compiles the current upstream lists with the compiler of every release still in use,
diffs them against that release's snapshot and publishes one file per release on GitHub Pages,
`updates/v1/<buildId>.json`, signed with an Ed25519 key that exists only as a CI secret. The extension checks every 6 hours (and on “Check
now” under Filter lists), verifies the signature with the public key bundled in the package and
validates every field before anything changes; a file that fails either check is ignored. Network
changes are applied per list, all or nothing, within a budget of 5,000 dynamic rules (at most 100
regex and 1,000 redirect or header rules) and 4,000 bundled rules switched off, which leaves the
rest of Chromium's limits for Velum's own rules and the user's filters. Bundled rules that changed
are switched off with `updateStaticRules` and their replacements added as dynamic rules; a merged
`requestDomains` rule that only gains domains stays on, and just the new domains are added.
Element-hiding changes patch the site-specific, procedural and lazy generic selectors, and changes to
pop-up filters decide at once which tabs are closed. Scriptlet
changes are data: on a site whose calls changed, the list's registered scripts leave the site out
and the background injects the calls through code-only runners bundled with the package. Updated
security-list hosts also update the dangerous-site warning. An older file is never applied over a
newer one, the update is dropped when a new version installs, and everything is rolled back when
updates are switched off or the browser rejects a rule.

**How your own filters work.** “My filters” and subscribed lists are compiled in an extension
page, never in the background: the dashboard compiles as you type (which is also how it finds the
lines it cannot apply) and when you save, and a short-lived hidden page recompiles
subscriptions once a day. Network filters go through the same DNR converter as the
bundled lists and become dynamic rules (ids 10,000–29,999), at most 20,000 of them with 800
regular expressions and 3,500 redirect or header rules; each source is applied all or nothing,
My filters first, and a regular expression Chromium cannot run is left out. Element hiding,
procedural filters and scriptlets are applied on navigation with the same scopes as the lists
(not at the Relaxed level, not on paused sites, not where “Fix this site” or Sites turned them
off); generic hiding is lazy, by class and id, like the lists’ own, and scriptlets run through the
code-only runners bundled with the package. Subscriptions may not use `trusted-*` scriptlets.
“Test on a page” checks the unsaved text against an open tab: network filters against the requests
in its log, hiding filters against its elements, without changing the page.

**How the element zapper works.** From the popup, Velum injects the zapper into the page’s top
frame. A transparent pane covers the page and takes the pointer, so the page receives no clicks; the
element under the pointer is found with `elementsFromPoint`. For the picked element the zapper
builds candidate selectors (its stable classes, its id, the same scoped by its parent, and a
structural path from the nearest ancestor with an id), skipping class names and ids that look
generated (CSS-in-JS hashes, CSS-module suffixes, long numbers). It counts what each one matches,
keeps the shortest selector for each count and orders them from broad to precise on the slider.
A hidden selector is stored under the page’s host and applied at once, and on later visits when the
page commits, as a user-origin stylesheet. These rules are yours, so they apply at every protection
level, but not while Velum is paused on the site.

## Known limitations

- About 60 of the lists’ 14,900 scriptlet filters are skipped: they use a scriptlet, or a form of one, that Velum
  cannot carry over exactly. Eight of them insert HTML that carries code of its own, which Velum never runs.
- `$badfilter` is applied when the lists are compiled: a filter that “uBlock filters – Unbreak” cancels in another
  list stays cancelled when you switch Unbreak off. `$badfilter` in your own filters cancels only your own.
- The dangerous-site warning covers whole sites. A single dangerous page or an address pattern on a security list
  is blocked with the browser’s own error page, which offers no way to continue; pause Velum on the site to open it.
- Scriptlets for sites written as `name.*` are injected when the navigation commits. That is usually,
  but not always, before the page’s first script.
- Scriptlets for the frames inside a site (`example.com>>`) are injected when the frame’s navigation commits. That is
  usually before the first script the frame loads from a file, but a script written into the frame’s own page may run
  earlier. The form works in scriptlet filters only, not in hiding or HTML filters.
- Scriptlet registrations are rebuilt each time the browser starts (persisting tens of thousands of
  site patterns would make every settings change take seconds). Tabs restored in the first moments
  after start-up may load without them.
- Not supported yet: generic procedural filters, `:matches-attr()`, `:watch-attr()`, `:others()`,
  CSS injection (`#$#`) and raw JavaScript rules (`#%#`).
- HTML filters (`##^`) and `$replace` need Firefox: no Chromium API lets an extension change a response before
  it is read. `$redirect-rule` and `$cname` also work only there. A page they apply to appears once it has arrived in full. Filter updates do not carry them; the filters of
  the release stay in use until the next one.
- Generic element hiding keyed by a class or id is applied a moment after the element appears
  (after the background answers the page’s first report), so a matching element may show
  briefly on a slow start. Selectors without such a key stay in the static stylesheet.
- Per-site exceptions to generic filters apply within the list that declares them; your own
  exceptions (`site#@#.ad`) lift site-specific and lazily applied generic hiding of every list, but
  not the few generic selectors in the static stylesheets.
- Your own scriptlets and those of subscribed lists are injected when the navigation commits, which
  is usually, but not always, before the page’s first script. `site#@#+js(name)` lifts only your own
  calls; turn every scriptlet off on a site with `site#@#+js()`.
- In Firefox, Velum matches requests itself (blocking `webRequest`) with Chromium's rule semantics. Trackers
  hidden behind CNAME records are uncloaked (by host, as in uBlock Origin), except for requests that go
  through a proxy; Chromium gives extensions no DNS API, so this is Firefox only.
- Firefox for Android runs the Firefox build with the same engine and features, except the DevTools
  panel (Android has no developer tools for extensions) and sync, since Firefox for Android keeps
  extension sync storage on the device; move your choices with a backup file instead. The dashboard
  switches to a single column with a menu on narrow screens, and the element zapper picks with a tap.
- Page activity counts what hiding rules match when you scan, so elements that a procedural
  `:remove()` filter already took out of the page are not counted. Scriptlets are listed when Velum
  runs them on the page; whether a scriptlet found anything to change is not known. A
  cookie banner answered just before the site reloads itself leaves no record on the new page.
- Browsers do not let extensions stop a tab from opening, so an ad tab is closed as soon as its address is
  known and may flash; on Chromium its first request may already have been sent. `$popunder` filters, for ads
  that take over the page you came from, are not supported. Firefox for Android reports only tabs opened by a
  script, so there an ad behind a plain link is not closed.
- Cookie auto-reject handles the consent platforms its rules know; other banners are only hidden.
  Choices already stored by a site are left as they are. A site’s own consent pop-up that appears
  later than about ten seconds after a consent platform is detected may be hidden instead of
  answered.
- The element zapper works in the page’s top frame and applies its rules there, on the exact host
  it was used on (not on other subdomains). Elements that appear only on hover cannot be picked.
- Site tweaks follow the markup of the sites they target and stop working when it changes until
  Velum is updated. “Stop autoplaying video” cannot reach media a page never adds to the document or
  keeps in a closed shadow root, and pauses media only after it started, so a moment of sound may
  play. “Stop notification requests” stops sites from asking; sites you already allowed are
  unaffected.
- Where cookie banners are switched off for a site, Velum neither answers nor hides its banner, but the
  Cookie notices list may still block a script the banner needs.
- Clipboard protection covers the sites and command patterns in “uBlock filters”; a trap that uses another
  wording is not recognised. Its notice follows the browser's language, not Velum's.
- The browser reserves some keys, and another extension may already use a shortcut; it then has none until
  you set one. Firefox for Android has neither shortcuts nor a right-click menu.
- The translations other than English and Ukrainian have not been reviewed by native speakers yet.
  Corrections are welcome (see [CONTRIBUTING.md](CONTRIBUTING.md)).
- The privacy report counts third-party requests blocked by ad and tracker lists (not your own
  filters, protection levels or annoyance lists) and names owners from a hand-made map of about a
  hundred companies; other domains are listed on their own. Sites are counted up to 200 per domain
  and day.
- Filter updates leave some changes for the next release: generic selectors removed from the
  static stylesheet, scriptlets on `name.*` sites, on every site or in the frames inside a site, and list-wide `$generichide` /
  `$elemhide` sites. On a site whose scriptlets an update changed, that list's scriptlets are
  injected when the navigation commits instead of being registered for `document_start`.

See the [roadmap](docs/ROADMAP.md) for what comes next.

## Privacy

Velum collects nothing. Statistics are computed and stored locally in your browser. See
[PRIVACY.md](PRIVACY.md).

## Contributing

Bug reports, filter issues and pull requests are welcome. Please read
[CONTRIBUTING.md](CONTRIBUTING.md) first.

## License

Velum is free software, licensed under the [GNU General Public License v3.0 or later](LICENSE).

The extension package bundles scriptlets and redirect resources from
[AdGuard Scriptlets](https://github.com/AdguardTeam/Scriptlets) (GPL-3.0), so a built package as a
whole is distributed under the terms of the GPL-3.0.

Cookie auto-reject bundles [DuckDuckGo Autoconsent](https://github.com/duckduckgo/autoconsent)
(code and consent-platform rules) unmodified under the
[Mozilla Public License 2.0](https://www.mozilla.org/MPL/2.0/), which is compatible with the
GPL-3.0. Its source is available from that repository and the `@duckduckgo/autoconsent` npm
package, and the licence text ships in the package as `autoconsent/LICENSE.txt`.

First- and third-party checks use the [Public Suffix List](https://publicsuffix.org) (MPL-2.0) bundled
with [tldts](https://github.com/remusao/tldts) (MIT; `tldts/LICENSE.txt` in the package).
