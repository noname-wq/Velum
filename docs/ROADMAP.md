# Roadmap

Velum ships in small, verifiable milestones. Each one ends with passing unit and end-to-end tests.

## Market context (December 2026)

| Product | Strengths | Gaps Velum targets |
| --- | --- | --- |
| **uBlock Origin** | Most capable engine (GPL-3.0) | Removed from the Chrome Web Store on 31 August 2026 with the end of Manifest V2. The interface is built for experts. |
| **uBlock Origin Lite** | Efficient, fully declarative MV3 | No custom filters, dynamic filtering or logger. Lists update only with extension releases. |
| **AdGuard** | Broad feature set | Dense interface and upsell to paid products |
| **Ghostery** | Approachable tracker focus | Less control for advanced users |
| **AdBlock / Adblock Plus** | Large install base | “Acceptable Ads” and the extension’s own donation prompts |

Recurring user pain points: site breakage with no clear fix, cookie banners, anti-adblock walls,
no explanation of *why* something was blocked, and dated UX.

---

## ✅ v0.1: Foundation
- WXT + Svelte 5 + Tailwind CSS v4, light/dark design tokens
- Popup: per-site pause, protection level, live counters
- Dashboard: overview, filter lists, sites, settings
- Per-site pause through one dynamic `allowAllRequests` rule

## ✅ v0.2: Real blocking
- List compiler (`scripts/build-lists.ts`): download cache, `!#if` / `!#include`
  preprocessing, network → DNR via `@adguard/dnr-converter`, RE2 regex validation
- **Rule optimiser:** merges host-only filters into `requestDomains` rules. 11 lists,
  ≈140k filters → ≈26k rules
- Static rulesets toggled from the dashboard, with a rule-budget planner and over-budget warnings
- Cosmetic filtering: generic CSS through registered content scripts, site-specific CSS through
  user-origin `insertCSS`, `$generichide` / `$elemhide` exceptions
- End-to-end tests in real Chromium (Playwright)

## v0.3: Scriptlets and redirects
- Bundle uBO scriptlets and redirect resources (GPL-3.0), injected in the page’s main world
- `$redirect` rules with `web_accessible_resources`
- Procedural cosmetic filters (`:has-text`, `:upward`, …) in a lightweight content script
- Lazy generic cosmetics: match generic selectors against classes and ids actually present in the
  page, so per-site generic exceptions can be honoured

## v0.4: The differentiators
- **Fix this site:** bisect rule categories, find the offending filter, offer a scoped exception
- **Protection levels** wired to rules (Strict: third-party fonts and frames; Lockdown: scripts)
- **Cookie banners:** automatic “reject all” through consent-platform rules, then hide
- **Element zapper:** point-and-hide with a selector-precision slider and undo history
- **Request log:** per-tab timeline that names the rule and list behind each block

## v0.5: Polish and reach
- Rule editor (highlighting, linting, test on the current page) and command palette (Ctrl+K)
- Filter updates between releases (diffs applied as dynamic rules)
- `storage.sync` and encrypted backup export/import
- Localisation: English and Ukrainian
- Firefox backend using blocking `webRequest`
- Store listings: Chrome Web Store, Microsoft Edge Add-ons, Firefox Add-ons
