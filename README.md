<div align="center">

<img src="assets/logo.svg" width="96" alt="Velum logo">

# Velum

**A calm, fast, privacy-first blocker for ads, trackers and annoyances.**

[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-5b45d6)](LICENSE)
![Manifest V3](https://img.shields.io/badge/Manifest-V3-5b45d6)
![Chromium](https://img.shields.io/badge/Chromium-123%2B-4a2fc4)
![Firefox](https://img.shields.io/badge/Firefox-128%2B-4a2fc4)
![Status](https://img.shields.io/badge/status-alpha-orange)

<img src="docs/screenshots/popup-light.png" width="300" alt="Velum popup, light theme">
&nbsp;&nbsp;
<img src="docs/screenshots/popup-dark.png" width="300" alt="Velum popup, dark theme">

</div>

---

Velum is a modern content blocker built for Manifest V3. It pairs the community filter lists you
already trust with an interface people actually enjoy using. You can see what was blocked, pause a
site in one click and choose how strict each site should be, without learning filter syntax.

## Highlights

- **Native-speed blocking.** Filter lists are compiled at build time into Chromium's
  `declarativeNetRequest` rules, so the browser does the matching itself, with no extension
  code on the request path.
- **Lean rulesets.** A rule optimiser folds host-only filters into shared `requestDomains`
  rules. All eleven bundled lists (≈140,000 network filters) fit in **≈26,000 rules**, under
  Chromium's guaranteed per-extension quota.
- **Element hiding without page scripts.** Generic cosmetic filters ship as precompiled
  stylesheets that the browser injects natively. Site-specific filters are applied as user-origin
  styles that pages cannot override.
- **Per-site control.** Pause protection or pick a protection level for any site from the popup.
- **Honest by default.** No telemetry, no accounts, no “acceptable ads”, no self-promotion.

## Screenshots

| Overview | Filter lists |
| --- | --- |
| ![Overview](docs/screenshots/dashboard-overview.png) | ![Filter lists](docs/screenshots/dashboard-lists.png) |

## Comparison

| | uBlock Origin Lite | AdGuard | **Velum** |
| --- | :---: | :---: | :---: |
| Polished, modern interface | – | ◐ | ✓ |
| Per-site pause and protection levels | ◐ | ◐ | ✓ |
| Rule budget shown to the user | – | – | ✓ |
| “Fix this site” assistant | – | – | Planned |
| Cookie banners: hide | ✓ | ✓ | ✓ |
| Cookie banners: automatic “reject all” | – | – | Planned |
| Request log explaining *why* | – | ✓ | Planned |
| Telemetry, upsell or acceptable ads | None | Upsell | None |

## Bundled filter lists

| Category | Lists | Default |
| --- | --- | :---: |
| Ads | EasyList · uBlock filters · Peter Lowe’s list | On |
| Privacy | EasyPrivacy · uBlock filters – Privacy | On |
| Security | Malicious URL Blocklist (URLhaus) | On |
| Annoyances | Cookie notices · Pop-ups & newsletters | On |
| Annoyances | “Open in app” banners · Chat & social widgets | Off |
| Regional | Ukrainian | Off |

Lists are maintained by their respective authors and remain under their own licences.

## Installation

Velum is in **alpha** and not yet published to extension stores.

1. Build it (see [Development](#development)).
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked** and select
   `.output/chrome-mv3`.

## Development

**Requirements:** Node.js 20+ and npm. Chromium for end-to-end tests is installed by Playwright.

```bash
npm install
npm run dev            # compile lists, launch Chromium with the extension, hot reload
npm run build          # production build → .output/chrome-mv3
npm run check          # svelte-check + TypeScript
npm test               # unit tests (Vitest)
npm run test:e2e       # end-to-end tests in real Chromium (Playwright; run `npm run build` first)
```

| Script | Purpose |
| --- | --- |
| `npm run lists` | Download (cached for 24 h) and compile filter lists |
| `npm run lists:refresh` | Same, ignoring the download cache |
| `npm run screenshots` | Regenerate the images in `docs/screenshots` |
| `npm run dev:firefox` · `build:firefox` | Firefox variants |
| `npm run zip` | Store-ready archive |

**Design preview.** Serve `.output/chrome-mv3` with any static server and open `popup.html` or
`dashboard.html`. Outside the extension the UI switches to demo data and `localStorage`.

### Architecture

```
scripts/build-lists.ts     catalogue → download → preprocess (!#if, !#include)
                           → network filters → DNR converter → optimiser → public/rulesets/*.json
                           → cosmetic filters → public/cosmetic/*.css (generic), *.json (per-site)
entrypoints/background.ts  enables rulesets within budget, registers generic CSS,
                           injects per-site CSS on navigation, keeps statistics
entrypoints/popup          per-site controls and live counters
entrypoints/dashboard      overview, filter lists, sites, settings
src/engine                 DNR, ruleset budget and cosmetic engines
src/ui                     design tokens and shared Svelte components
```

**Stack:** [WXT](https://wxt.dev) · TypeScript · Svelte 5 · Tailwind CSS v4 ·
[`@adguard/dnr-converter`](https://www.npmjs.com/package/@adguard/dnr-converter) · Vitest · Playwright.

## Known limitations

- **Scriptlets and redirect resources are not applied yet.** Some ads that need script injection,
  such as video ads on large platforms, still get through. This is the next milestone.
- Procedural cosmetic filters (`:has-text`, `:upward`, …) are skipped.
- Generic element-hiding filters that a list excepts on any site are dropped, to avoid hiding
  content where the list says not to.

See the [roadmap](docs/ROADMAP.md) for what comes next.

## Privacy

Velum collects nothing. Statistics are computed and stored locally in your browser. See
[PRIVACY.md](PRIVACY.md).

## Contributing

Bug reports, filter issues and pull requests are welcome. Please read
[CONTRIBUTING.md](CONTRIBUTING.md) first.

## License

Velum is free software, licensed under the [GNU General Public License v3.0 or later](LICENSE).
