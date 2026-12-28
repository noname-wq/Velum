import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { CATALOG } from './src/lists/catalog';
import { REPO_URL } from './src/links';
import type { CompiledIndex } from './src/lists/compiled';
import { adaptRulesForFirefox } from './scripts/lib/firefox';
import type { DnrRule } from './scripts/lib/optimize';

const require = createRequire(import.meta.url);
const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };

const compiledIndex = () => JSON.parse(readFileSync('src/lists/generated/index.json', 'utf8')) as CompiledIndex;

// Static rulesets compiled by `npm run lists` (scripts/build-lists.ts).
function ruleResources() {
  return compiledIndex().lists.map((l) => ({
    id: l.rulesetId,
    enabled: CATALOG.find((c) => c.id === l.id)?.defaultEnabled ?? false,
    path: `rulesets/${l.rulesetId}.json`,
  }));
}

// Filter updates between releases (`src/engine/updates.ts`): where the signed
// files are published and the public key they must verify against. Both can be
// overridden at build time; the end-to-end tests build a copy that trusts a
// throwaway key and a local server.
const UPDATE_URL = process.env.VELUM_UPDATE_URL ?? 'https://noname-wq.github.io/Velum/updates/v1/';
const UPDATE_PUBLIC_KEY =
  process.env.VELUM_UPDATE_PUBLIC_KEY ??
  (existsSync('keys/filter-updates.pub') ? readFileSync('keys/filter-updates.pub', 'utf8').trim() : '');

// https://wxt.dev/api/config.html
export default defineConfig({
  modules: ['@wxt-dev/module-svelte'],
  srcDir: '.',
  ...(process.env.VELUM_OUT_DIR ? { outDir: process.env.VELUM_OUT_DIR } : {}),
  // The sources zip for Firefox Add-ons review (`store/firefox-review-notes.md`). It carries the
  // downloaded filter lists (`.cache/lists`), so reviewers compile the very same lists offline,
  // and not what they compile to. WXT does not read .gitignore, so leave out test reports too.
  zip: {
    includeSources: ['**/*', '.cache/lists/**'],
    excludeSources: [
      'breakage-report/**',
      'test-results/**',
      'playwright-report/**',
      'public/{rulesets,sources,cosmetic,scriptlets,redirects,threats,popups,skips,html,modifiers,tweaks}/**',
      'src/lists/generated/**',
      'docs/screenshots/**',
      'store/images/**',
    ],
  },
  hooks: {
    // Cookie auto-reject rules (DuckDuckGo Autoconsent, MPL-2.0) ship with the
    // extension and are read by the background; nothing is fetched at runtime.
    'build:publicAssets': (wxt, files) => {
      // HTML and modifier filters need Firefox's response filters (`src/engine/html-filter.ts`, `modifiers.ts`).
      if (wxt.config.browser !== 'firefox') files.splice(0, files.length, ...files.filter((f) => !/^(?:html|modifiers)[\\/]/.test(f.relativeDest)));
      const rules = require.resolve('@duckduckgo/autoconsent/rules/compact-rules.json');
      files.push(
        { absoluteSrc: rules, relativeDest: 'autoconsent/rules.json' },
        { absoluteSrc: path.join(path.dirname(rules), '../LICENSE'), relativeDest: 'autoconsent/LICENSE.txt' },
        { absoluteSrc: path.resolve('node_modules/tldts/LICENSE'), relativeDest: 'tldts/LICENSE.txt' },
      );
    },
    // Firefox's webRequest engine knows no Chromium-only resource types; adapt the copies in its build.
    'build:done': (wxt) => {
      if (wxt.config.browser !== 'firefox') return;
      const dir = path.join(wxt.config.outDir, 'rulesets');
      let dropped = 0;
      for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
        const full = path.join(dir, file);
        const result = adaptRulesForFirefox(JSON.parse(readFileSync(full, 'utf8')) as DnrRule[]);
        dropped += result.dropped;
        writeFileSync(full, JSON.stringify(result.rules));
      }
      wxt.logger.info(`Firefox rulesets adapted (${dropped} Chromium-only rules left out)`);
    },
  },
  vite: () => ({
    plugins: [tailwindcss()],
    define: {
      __VELUM_VERSION__: JSON.stringify(pkg.version),
      // `src/lists/build-id.ts`
      __VELUM_BUILD_ID__: JSON.stringify(compiledIndex().buildId ?? ''),
      __VELUM_UPDATE_URL__: JSON.stringify(UPDATE_URL),
      __VELUM_UPDATE_KEY__: JSON.stringify(UPDATE_PUBLIC_KEY),
    },
  }),
  manifest: ({ browser }) => ({
    // Store and browser texts come from `public/_locales` (English is the default).
    name: '__MSG_extName__',
    description: '__MSG_extDescription__',
    default_locale: 'en',
    // Shown as the add-on's homepage in the browser's extension list.
    homepage_url: REPO_URL,
    permissions: [
      'storage',
      'tabs',
      'scripting',
      'webNavigation',
      // Chromium: observe-only, feeds the per-tab request log. Firefox: also
      // Velum's network engine (blocking `webRequest`, `src/engine/webrequest.ts`).
      'webRequest',
      ...(browser === 'firefox' ? ['webRequestBlocking'] : ['declarativeNetRequest', 'declarativeNetRequestFeedback']),
      // Firefox: canonical names of request hosts, to block trackers hidden behind a
      // first-party CNAME (`src/engine/webrequest.ts`). Chromium has no such API.
      ...(browser === 'firefox' ? ['dns'] : []),
      // Leak hardening: hyperlink auditing and the WebRTC IP handling policy (`src/engine/leaks.ts`).
      'privacy',
      // The check for signed filter updates every 6 hours (`src/engine/updates.ts`).
      'alarms',
      // Velum's items in the right-click menu of pages (`src/engine/quick-actions.ts`).
      'contextMenus',
      // Chromium: compiles subscribed lists in a short-lived offscreen document
      // (`entrypoints/offscreen`), since the background cannot hold the converter.
      ...(browser === 'firefox' ? [] : ['offscreen']),
    ],
    host_permissions: ['<all_urls>'],
    options_ui: { page: 'dashboard.html', open_in_tab: true },
    action: { default_title: 'Velum' },
    // Keyboard shortcuts (`src/engine/quick-actions.ts`); the browser lets the user change them.
    commands: {
      [browser === 'firefox' ? '_execute_browser_action' : '_execute_action']: { suggested_key: { default: 'Alt+Shift+V' } },
      zap: { suggested_key: { default: 'Alt+Shift+Z' }, description: '__MSG_menu_zap__' },
      pause: { suggested_key: { default: 'Alt+Shift+P' }, description: '__MSG_menu_pause__' },
      log: { description: '__MSG_menu_log__' },
    },
    // Firefox reads the same rulesets from `rulesets/*.json` in its webRequest engine.
    ...(browser === 'firefox' ? {} : { declarative_net_request: { rule_resources: ruleResources() } }),
    // Chromium: the policies an organisation may set (`src/storage/managed-core.ts`). Firefox
    // reads them from `policies.json` (`3rdparty.Extensions`) without a schema.
    ...(browser === 'firefox' ? {} : { storage: { managed_schema: 'managed-schema.json' } }),
    // `$redirect` targets (copied by `npm run lists`). A dynamic URL keeps
    // pages from probing for the extension through these files.
    web_accessible_resources: [
      { resources: ['redirects/*'], matches: ['<all_urls>'], use_dynamic_url: true },
      // Link unwrapping: tracking-redirector navigations are sent here (`src/engine/unwrap.ts`).
      { resources: ['unwrap.html'], matches: ['<all_urls>'], use_dynamic_url: true },
      // Malicious-site warning: top-level navigations to dangerous hosts are sent here (`src/engine/threats.ts`).
      { resources: ['warning.html'], matches: ['<all_urls>'], use_dynamic_url: true },
    ],
    ...(browser === 'firefox'
      ? {
          browser_specific_settings: {
            gecko: {
              id: 'velum@velum.dev',
              strict_min_version: '128.0',
              data_collection_permissions: { required: ['none'] },
            },
            // Firefox for Android: the same build (`isAndroid` in `src/platform/ext.ts`).
            gecko_android: { strict_min_version: '128.0' },
          },
        }
      // 137: Ed25519 in WebCrypto, which verifies filter updates.
      : { minimum_chrome_version: '137' }),
  }),
});
