import { mount } from 'svelte';
import '@/src/ui/app.css';
import App from './App.svelte';
import { initI18n } from '@/src/i18n';
import { getSettings } from '@/src/storage/settings';
import { usePublicSuffixes } from '@/src/engine/public-suffixes';
import { markMobile } from '@/src/platform/ext';

markMobile();
usePublicSuffixes();

// Messages load before the first render, so every text is in the interface language.
await initI18n((await getSettings()).language);

export default mount(App, { target: document.getElementById('app')! });
