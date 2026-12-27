Velum is an open-source content blocker (GPL-3.0-or-later): https://github.com/noname-wq/Velum (architecture: docs/ARCHITECTURE.md)

BUILD FROM THE SOURCES ZIP (Linux or macOS, Node.js 24 LTS (24.22.1 or later), npm 11)
1. Unpack velum-<version>-sources.zip into an empty directory.
2. npm ci
3. npm run build:firefox:offline
4. .output/firefox-mv2/ is identical, file for file, to the submitted package.
Step 3 compiles the lists kept in .cache/lists/ (as downloaded for this release) with scripts/build-lists.ts, then builds with WXT and Vite. No network is needed after npm ci.

GENERATED FILES: rulesets/, sources/ (network rules from the lists, via @adguard/dnr-converter), cosmetic/ (hiding selectors), scriptlets/ (@adguard/scriptlets code and Velum's own from scripts/scriptlets/, embedded verbatim, arguments as JSON), html/, modifiers/ (HTML and $replace filters), redirects/ (stand-ins from @adguard/scriptlets), threats/ (malware hosts), popups/ (ad tabs), skips/ (redirectors), autoconsent/ (@duckduckgo/autoconsent rules, copied unchanged).

REMOTE CODE: NONE. Velum makes two kinds of requests of its own, both for data only:
- An optional filter update every 6 hours: Ed25519-signed, verified with the bundled key and validated before use.
- Filter lists the user subscribes to (none by default): downloaded from the addresses the user entered, about once a day, and parsed on the device. They cannot use trusted-* scriptlets.
Scriptlets always run from bundled code.

LINTER WARNINGS (0 errors)
- DANGEROUS_EVAL in scriptlets/**, redirects/noeval.js, prevent-bab.js: scriptlets that replace or wrap the page's own eval/Function to disarm ad scripts; they never evaluate strings of their own.
- DANGEROUS_EVAL in chunks/user-filters-compile-*.js: core-js global shim (Function('return this')) and js-yaml's !!js/function type, both bundled by dependencies and never reached. Extension pages only.
- COINMINER_USAGE_DETECTED in rulesets/sources JSON: rules blocking miners.
- INLINE_SCRIPT in redirects/click2load.html: a stand-in served to web pages, never an extension page.
- UNSAFE_VAR_ASSIGNMENT: zapper.js builds its panel from a constant template with HTML-escaped messages; chunks/fix-core-*.js is Svelte's compiled template code; optimizely.js is @adguard/scriptlets code.
- KEY_FIREFOX_*_UNSUPPORTED_BY_MIN_VERSION: Firefox 128-139 ignore data_collection_permissions.

PERMISSIONS: webRequest/webRequestBlocking (Velum's network engine and session-only request log; filterResponseData applies HTML and $replace filters), dns (CNAME uncloaking, never for proxied requests, can be switched off), scripting + <all_urls> (hiding, scriptlets, cookie-banner rejection), privacy (link pings, optional WebRTC limit), tabs, webNavigation, storage, alarms, contextMenus.

No data is collected (data_collection_permissions: none).

TRY IT: open any news site; the toolbar button counts blocks. Options page: request log with the filter behind each block.
