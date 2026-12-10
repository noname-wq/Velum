import { mount } from 'svelte';
import '@/src/ui/app.css';
import App from './App.svelte';
import { initI18n } from '@/src/i18n';
import { getSettings } from '@/src/storage/settings';
import { useLogRelay } from '@/src/engine/request-log-relay-core';

// Firefox gives DevTools pages only content-script APIs (no tabs, storage.session or
// scripting): the log, the open tabs and page activity come from the background.
if (import.meta.env.FIREFOX) useLogRelay();

// Messages load before the first render, so every text is in the interface language.
await initI18n((await getSettings()).language);

export default mount(App, { target: document.getElementById('app')! });
