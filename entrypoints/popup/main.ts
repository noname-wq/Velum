import { mount } from 'svelte';
import '@/src/ui/app.css';
import App from './App.svelte';

export default mount(App, { target: document.getElementById('app')! });
