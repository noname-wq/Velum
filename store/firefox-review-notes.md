Velum is an open-source content blocker (GPL-3.0-or-later): https://github.com/noname-wq/Velum

HOW TO BUILD THE SUBMITTED PACKAGE FROM THE SOURCES ZIP

Requirements: Linux or macOS, Node.js 24 LTS with npm 11. No network access is needed after step 2.

1. Unpack velum-<version>-sources.zip into an empty directory and open a terminal there.
2. npm ci
3. npm run build:firefox:offline
4. The extension is in .output/firefox-mv2/ and is identical, file for file, to the submitted package.

Step 3 compiles the filter lists in .cache/lists/ (the exact copies downloaded for this release, kept in the sources zip) into rulesets, stylesheets and scriptlet files under public/, then builds the extension with WXT and Vite. The compiler is scripts/build-lists.ts; with --offline it reads only those copies.

WHAT IS GENERATED, AND FROM WHAT

- rulesets/*.json, sources/*.json: network rules converted from the filter lists by @adguard/dnr-converter (scripts/build-lists.ts, scripts/lib/optimize.ts). In Firefox they are applied by Velum's own blocking webRequest engine (src/engine/webrequest-core.ts, src/engine/webrequest.ts).
- cosmetic/*: element-hiding selectors from the lists.
- scriptlets/**/*.js: one file per list and scriptlet, each embedding the scriptlet code of @adguard/scriptlets (GPL-3.0) verbatim, with the arguments from the filter lists as JSON data (scripts/lib/scriptlets.ts). scriptlets/lib/*.js are the same scriptlets as runners that take their arguments from Velum (used for filter updates and the user's own filters).
- redirects/*: harmless stand-in resources (empty scripts, transparent images) from @adguard/scriptlets.
- threats/*.json: hosts from the malware and phishing lists, for the warning page.
- tweaks/index.json: site tweaks compiled from src/lists/tweaks.ts.
- autoconsent/rules.json: the cookie-banner rules of @duckduckgo/autoconsent (MPL-2.0), copied unchanged from node_modules by wxt.config.ts.
- chunks/*.js, assets/*.css, the entrypoint scripts: Velum's TypeScript and Svelte sources (entrypoints/, src/) bundled and minified by Vite.

REMOTE CODE: NONE

Velum never evaluates code from strings and loads no remote scripts. Its only own network request is a daily, optional check for a signed filter-list update (src/engine/updates.ts): the file is data (rules, selectors, scriptlet arguments), verified with an Ed25519 signature against the public key bundled in the package and validated field by field before use; scriptlets always run from the bundled code. Filter lists the user subscribes to by address are also data, compiled on the device, and may call only bundled scriptlets (never trusted-* ones).

LINTER WARNINGS (web-ext lint: 0 errors)

- DANGEROUS_EVAL in scriptlets/**, redirects/noeval.js, redirects/prevent-bab.js: scriptlets from @adguard/scriptlets that run in web pages to disarm ad scripts. They mention eval and Function in order to replace or wrap the page's own (for example prevent-eval-if, noeval); they never evaluate strings of their own.
- DANGEROUS_EVAL in chunks/user-filters-compile-*.js: the core-js global shim inside @adguard/dnr-converter (`Function('return this')()`, reached only where `self` is missing, never in an extension page). This chunk runs only in the dashboard and the offscreen document, to compile the user's own filters.
- COINMINER_USAGE_DETECTED in rulesets/*.json and sources/*.json: filter rules that block coin-miner domains (EasyPrivacy, AdGuard French), not miners.
- INLINE_SCRIPT in redirects/click2load.html: a stand-in resource from @adguard/scriptlets, served to web pages in place of blocked frames by `$redirect` filters; never opened as an extension page.
- UNSAFE_VAR_ASSIGNMENT in zapper.js: the element zapper's panel, built from a constant template whose only variable parts are Velum's own messages, HTML-escaped (entrypoints/zapper.ts). In chunks/Segmented-*.js: Svelte's compiled template code.
- KEY_FIREFOX_*_UNSUPPORTED_BY_MIN_VERSION: data_collection_permissions is declared for current Firefox versions and ignored by older ones, which Velum still supports (128 and later).

PERMISSIONS

- webRequest, webRequestBlocking: Velum's network engine (Firefox has no static rulesets for it) and the session-only request log.
- dns: blocks trackers hidden behind a first-party CNAME. Requests through a proxy are never looked up; the setting can be turned off.
- scripting, <all_urls>: element hiding, scriptlets and cookie-banner rejection on the pages the user visits.
- privacy: turns off hyperlink auditing and optionally limits WebRTC to the proxy.
- tabs, webNavigation, storage, alarms: popup, page-load timing, settings, daily update check.

No data is collected (data_collection_permissions: none). Privacy policy: https://github.com/noname-wq/Velum/blob/main/PRIVACY.md

HOW TO TRY IT

Open any news site: the toolbar button counts what was blocked. The dashboard (Add-ons › Velum › Options) has the request log, which names the filter and list behind every block, and the settings. A test page for the malicious-site warning: any host from threats/*.json.
