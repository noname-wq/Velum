# Velum roadmap

## Market analysis (December 2026)

- **uBlock Origin** (GPL-3.0) — the strongest engine, but removed from the Chrome Web Store on
  2026-08-31 when Manifest V2 ended. Fully featured only on Firefox. Interface is built for experts
  (dynamic-filtering matrix, table logger).
- **uBlock Origin Lite** (MV3) — fully declarative: no custom filters, no dynamic filtering, no
  logger; filter lists only update with an extension release; no convenient allowlist.
- **AdGuard** (MV3) — more controls, but a heavy interface and upsell to paid products.
- **Ghostery** — tracker-focused, nicer UI, less control for advanced users.
- **AdBlock / Adblock Plus** — “Acceptable Ads”, donation pop-ups; most common user complaints.
- Recurring pain points: site breakage with no clear fix, anti-adblock walls, YouTube, cookie
  banners, no “why was this blocked”, outdated UX.

## Phase 0 — foundation ✅
WXT + Svelte 5 + Tailwind v4 scaffold, design tokens (light/dark), popup, dashboard, typed storage,
per-site pause via a DNR `allowAllRequests` rule, starter ruleset, badge count, unit tests.

## Phase 1 — real blocking
- `scripts/build-rulesets.ts`: download lists from `src/lists/catalog.ts`, convert network filters
  to DNR rulesets named `<category>-<list>` (AdGuard declarative converter, GPL-3.0).
- Enable/disable static rulesets from the Filter lists page (`updateEnabledRulesets`).
- Rule budget manager (static/dynamic limits, regex limits).
- Cosmetic filtering: per-domain selector index, injected via content script.
- Scriptlets / redirect resources (uBO resources, GPL-3.0).

## Phase 2 — differentiators
- **Fix this site**: bisect rule categories, find the offending rule, offer a scoped exception.
- **Protection levels** wired to rules (Strict: third-party fonts/frames; Lockdown: scripts).
- **Cookie banners**: auto-reject via consent-management-platform rules, then hide.
- **Element zapper** with selector-precision slider and undo history.
- **Request log** timeline with “blocked by rule X from list Y”.
- Insights: trackers by company, data/time saved.

## Phase 3 — polish & reach
- Rule editor (highlighting, linting, test on page), command palette (Ctrl+K).
- `storage.sync` + encrypted backup export/import.
- i18n (English, Ukrainian).
- Filter updates without a release (diff → dynamic rules).
- Firefox backend using blocking `webRequest`.
- Store listings: Chrome Web Store, Edge Add-ons, Firefox Add-ons.
