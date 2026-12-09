<p align="center"><img src="assets/logo.svg" width="88" alt="Velum logo"></p>

<h1 align="center">Velum</h1>
<p align="center">Calm, fast, privacy-first blocker for ads, trackers and annoyances.</p>

---

Velum is a modern content blocker for Chromium browsers (Manifest V3) with Firefox support planned.
It focuses on what existing blockers get wrong: a dated, technical interface, no clear way to fix a
broken site, and almost no explanation of what was blocked and why.

## Why Velum

| | uBlock Origin Lite | AdGuard | Velum |
|---|---|---|---|
| Modern, polished UI | – | ± | ✓ |
| “Fix this site” assistant | – | – | planned |
| Per-site protection levels | ± (3 modes) | – | ✓ |
| Cookie banner auto-reject | lists only | lists only | planned (auto-reject + hide) |
| Request log with “why blocked” | – | ✓ | planned |
| Filter updates without a release | – | ✓ | planned |
| Telemetry / upsell / acceptable ads | none | upsell | none |

## Status

**v0.1 — foundation.** Working today:

- Popup with per-site on/off, protection level, live blocked count (ads / trackers split)
- Dashboard: overview stats, filter-list catalogue, paused sites, settings, light/dark theme
- Network blocking via `declarativeNetRequest` with a small built-in starter ruleset
- Toolbar badge with the per-page block count

See [docs/ROADMAP.md](docs/ROADMAP.md) for what comes next.

## Development

Requirements: Node 20+, npm, a Chromium-based browser (or Firefox).

```bash
npm install
npm run dev          # Chromium with the extension loaded, hot reload
npm run dev:firefox  # Firefox
npm run build        # production build in .output/chrome-mv3
npm run check        # svelte-check + TypeScript
npm test             # unit tests (vitest)
```

To load a build manually: open `chrome://extensions`, enable *Developer mode*, *Load unpacked* →
`.output/chrome-mv3`.

**Design preview without loading the extension:** after `npm run build`, serve
`.output/chrome-mv3` with any static server and open `popup.html` or `dashboard.html`. The UI
detects it is not running as an extension and uses demo data and `localStorage`.

## Stack

[WXT](https://wxt.dev) · TypeScript · Svelte 5 · Tailwind CSS v4 · declarativeNetRequest.

## Licence

GPL-3.0-or-later. Filter lists remain under their authors’ licences.
