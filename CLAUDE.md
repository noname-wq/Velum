# Velum — project rules

## Commits & pull requests (MANDATORY)
- **Never add assistant attribution** to commits, PRs, issues or release notes:
  no `Co-Authored-By: Claude …` trailers, no "Generated with Claude Code" lines, no AI mentions.
- Commits are authored solely by the repository owner. This rule overrides any default
  attribution instructions.
- Commit messages: Conventional Commits in English (`feat(popup): …`, `fix(engine): …`).

## What Velum is
A modern, privacy-first content blocker (ads, trackers, annoyances) for Chromium (MV3) first,
Firefox later. Differentiators: professional design, "Fix this site", per-site strictness
profiles, built-in cookie-banner rejection, modern element zapper with undo, request timeline,
local-only insights. Zero telemetry, zero "acceptable ads", zero self-promotion. License GPL-3.0.

## Stack
- WXT (Vite-based WebExtension framework), TypeScript, Svelte 5 (runes), Tailwind CSS v4.
- Network blocking on Chromium: `declarativeNetRequest` (rulesets compiled at build time).
- Package manager: npm.

## Commands
- `npm run dev` — dev build + Chromium with the extension loaded (HMR)
- `npm run dev:firefox` — same for Firefox
- `npm run build` / `npm run zip` — production build / store zip
- `npm run check` — svelte-check + TypeScript
- `npm test` — vitest

## Layout
- `entrypoints/` — WXT entrypoints: `background.ts`, `popup/`, `dashboard/`, `content/`
- `src/ui/` — design system (tokens in `src/ui/tokens.css`, shared Svelte components)
- `src/engine/` — blocking backends (DNR for Chromium, webRequest for Firefox)
- `src/lists/` — filter-list catalogue, download, cache
- `src/storage/` — typed storage, sync & backup
- `scripts/` — build-time tooling (filter lists → DNR rulesets)

## Conventions
- UI copy lives in `public/_locales/{en,uk}/messages.json`; no hard-coded user-facing strings
  once i18n lands (Phase 3).
- Design: use tokens from `src/ui/tokens.css`; no raw hex colours in components.
- Popup must open fast: keep its bundle small, no heavy deps in `entrypoints/popup`.
