import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync } from 'node:fs';
import { CATALOG } from './src/lists/catalog';
import type { CompiledIndex } from './src/lists/compiled';

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };

// Static rulesets compiled by `npm run lists` (scripts/build-lists.ts).
function ruleResources() {
  const index = JSON.parse(readFileSync('src/lists/generated/index.json', 'utf8')) as CompiledIndex;
  return index.lists.map((l) => ({
    id: l.rulesetId,
    enabled: CATALOG.find((c) => c.id === l.id)?.defaultEnabled ?? false,
    path: `rulesets/${l.rulesetId}.json`,
  }));
}

// https://wxt.dev/api/config.html
export default defineConfig({
  modules: ['@wxt-dev/module-svelte'],
  srcDir: '.',
  vite: () => ({
    plugins: [tailwindcss()],
    define: { __VELUM_VERSION__: JSON.stringify(pkg.version) },
  }),
  manifest: ({ browser }) => ({
    name: 'Velum',
    description: 'Calm, fast, privacy-first blocker for ads, trackers and annoyances.',
    permissions: [
      'storage',
      'tabs',
      'scripting',
      'webNavigation',
      // Observe-only (no blocking): feeds the per-tab request log.
      'webRequest',
      'declarativeNetRequest',
      'declarativeNetRequestFeedback',
    ],
    host_permissions: ['<all_urls>'],
    options_ui: { page: 'dashboard.html', open_in_tab: true },
    action: { default_title: 'Velum' },
    declarative_net_request: { rule_resources: ruleResources() },
    // `$redirect` targets (copied by `npm run lists`). A dynamic URL keeps
    // pages from probing for the extension through these files.
    web_accessible_resources: [
      { resources: ['redirects/*'], matches: ['<all_urls>'], use_dynamic_url: true },
    ],
    ...(browser === 'firefox'
      ? {
          browser_specific_settings: {
            gecko: {
              id: 'velum@velum.dev',
              strict_min_version: '128.0',
              data_collection_permissions: { required: ['none'] },
            },
          },
        }
      : { minimum_chrome_version: '123' }),
  }),
});
