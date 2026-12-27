# src/engine — working notes

Loaded when working in this folder. Flows and extension points: `docs/ARCHITECTURE.md`.

## Module pairs
- `*-core.ts` is pure (no `browser` API) and unit-tested; the file without the suffix applies it in the
  background; `*-client.ts` is the popup or dashboard side. Put new logic in `-core` first and test it.
- Read-side modules (`updates-data.ts`, `request-log-client.ts`, `page-activity.ts`) must not write state.

## Before changing
- Anything injected into pages: follow `pageScopes` (`scopes.ts`) and keep `page-activity.ts` in step.
- Anything that adds DNR rules: reserve an id range in `dnr.ts` (header comment) and in the root
  `CLAUDE.md`, name the rules in `describeRule`, and decide whether `countMatched` (Firefox) and
  `countBlocks` (Chromium) count them.
  Apply them through `net()` (`net.ts`), never `browser.declarativeNetRequest`, so Firefox's
  `webRequest` engine (`webrequest.ts`) gets them too; only the background may call `net()`.
- A new rule shape (action, condition key) must also work in `webrequest-core.ts`; add a case to
  `tests/webrequest.test.ts`.
- Anything written to `storage.local` because of what a page did: skip private windows (`private-tabs.ts`).
- Generated files are fetched and cached per module (`Map<string, Promise<…>>`); caches built on the
  filter update must be cleared through `onUpdateChange`.
- `user-filters-compile.ts` pulls in `@adguard/dnr-converter`: import it only from extension pages
  (dashboard via dynamic import, the hidden page `entrypoints/offscreen`), never from the background or the popup.
- Background syncs run through `enqueue` (DNR) or `scheduleContentScripts` (registrations); never call
  them concurrently from new code.

## Checks
- `npm test` for `*-core.ts` changes; `npm run build && npm run test:e2e -- <spec>` for browser behaviour;
  `npm run build:firefox && npm run test:e2e:firefox` for the Firefox engine.
