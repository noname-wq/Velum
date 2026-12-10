/**
 * DevTools page: adds the Velum panel, the request log of the inspected tab
 * (`entrypoints/devtools-panel`). Runs while the developer tools are open.
 */
import { browser } from 'wxt/browser';

void browser.devtools.panels.create('Velum', '/icon/32.png', '/devtools-panel.html');
