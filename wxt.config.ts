import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

// https://wxt.dev/api/config.html
export default defineConfig({
  modules: ['@wxt-dev/module-svelte'],
  srcDir: '.',
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  manifest: ({ browser }) => ({
    name: 'Velum',
    description: 'Calm, fast, privacy-first blocker for ads, trackers and annoyances.',
    permissions: ['storage', 'tabs', 'declarativeNetRequest', 'declarativeNetRequestFeedback', 'scripting'],
    host_permissions: ['<all_urls>'],
    options_ui: { page: 'dashboard.html', open_in_tab: true },
    action: { default_title: 'Velum' },
    declarative_net_request: {
      rule_resources: [{ id: 'velum-starter', enabled: true, path: 'rulesets/velum-starter.json' }],
    },
    ...(browser === 'firefox'
      ? { browser_specific_settings: { gecko: {
              id: 'velum@velum.dev',
              strict_min_version: '128.0',
              data_collection_permissions: { required: ['none'] },
            }, } }
      : { minimum_chrome_version: '123' }),
  }),
});
