/**
 * Scriptlet injection (MAIN world).
 *
 * The list compiler emits one self-contained script per (list, scriptlet
 * implementation, shard), each carrying its own host → calls table (see
 * `scripts/lib/scriptlets.ts`). At runtime:
 *
 * - Exact hosts: the scripts are registered with `scripting.registerContentScripts`
 *   in the MAIN world at `document_start`, matched only on the hosts that use
 *   them. The browser runs registered scripts before any page script, which is
 *   what anti-adblock and video-ad scriptlets need, and with no extension
 *   round-trip per navigation.
 * - `entity.*` hosts (e.g. `google.*`) cannot be written as match patterns, so
 *   those scripts are injected with `scripting.executeScript({ world: 'MAIN',
 *   injectImmediately: true })` when a matching navigation commits. That is
 *   usually, but not always, before the page's first script.
 *
 * - Sites whose calls a filter update changed (exact hosts and their
 *   subdomains): the list's registered scripts leave them out, and the calls,
 *   with the update applied, are injected on navigation commit through the
 *   bundled code-only runners (`scriptlets/lib/<fn>.js`). Updates carry data only.
 *
 * - The user's own filters (“My filters”, subscriptions): their calls are
 *   injected on navigation commit through the same runners.
 *
 * - Filters for the frames inside a site (`host>>`): such a frame may be on any
 *   host, and a match pattern knows nothing of the page around it. Registering
 *   them everywhere would make every frame of every site parse their code, so
 *   they too are injected on commit, from the list's table
 *   (`scriptlets/<rulesetId>.frames.json`), and pages elsewhere pay nothing.
 *
 * Sites outside the scope (paused, Relaxed level, turned off) are excluded in all paths. Registrations are session-scoped
 * (re-created on browser startup) because persisting their match patterns
 * makes each change take seconds.
 */
import { browser } from 'wxt/browser';
import type { ScriptPublicPath } from 'wxt/utils/inject-script';
import { COMPILED, type CompiledList, type ScriptletRegistration } from '../lists/compiled';
import type { HostScope } from '../storage/settings';
import { injectionTarget, type FrameTarget } from './cosmetic';
import { excludePatterns, hostCandidates, hostMatchPatterns, matchesAny, webHostname, type ScriptletFrame } from './host-patterns';
import { parseScriptletTable, scriptletCallsFor, type ScriptletCall, type ScriptletTable } from './page-activity-core';
import { handOver, RUN_FILE, RUN_KEY, RUNNER_GLOBAL } from './scriptlet-runner';
import { patchedHostFor, patchedHostsFor, patchedScriptletCalls, patchedScriptletHosts, type ScriptletPatch } from './updates-core';
import { activeUpdate } from './updates-data';
import { userFrameCalls } from './user-filters-core';
import { activeUserView } from './user-filters-data';

export { hostMatchPatterns };

/**
 * The files of `prevent-clipboard-write` (`scripts/scriptlets/`), which keep “paste
 * this command” scams out of the clipboard on every site. The user can turn them
 * off (`settings.clipboardGuard`), and they are not listed as a page's activity.
 */
export const isClipboardGuard = (file: string) => file.includes('/velumPreventClipboardWrite.');
/** The same for a call that filter updates bring as data. The user's own filters run whatever the setting. */
export const isClipboardGuardCall = (call: ScriptletCall) => call[0] === 'ubo-trusted-prevent-clipboard-write';

const ID_PREFIX = 'velum-sl:';

const manifests = new Map<string, Promise<ScriptletRegistration[]>>();

function loadManifest(rulesetId: string): Promise<ScriptletRegistration[]> {
  let p = manifests.get(rulesetId);
  if (!p) {
    p = fetch(browser.runtime.getURL(`/scriptlets/${rulesetId}.json` as '/'))
      .then((r) => r.json() as Promise<ScriptletRegistration[]>)
      .catch(() => []);
    manifests.set(rulesetId, p);
  }
  return p;
}

function listsWithScriptlets(enabledRulesets: string[]): CompiledList[] {
  return COMPILED.lists.filter((l) => enabledRulesets.includes(l.rulesetId) && l.scriptletFiles > 0);
}

/** rulesetId → scriptlet changes of the filter update in effect. */
async function scriptletPatches(): Promise<Map<string, ScriptletPatch>> {
  const update = await activeUpdate();
  const out = new Map<string, ScriptletPatch>();
  for (const [id, patch] of Object.entries(update?.lists ?? {})) {
    if (patch.scriptlets && Object.keys(patch.scriptlets).length) out.set(id, patch.scriptlets);
  }
  return out;
}

const tables = new Map<string, Promise<ScriptletTable | null>>();

/** The call table of a generated file, read from its JSON data lines (never run). */
export function loadScriptletTable(file: string): Promise<ScriptletTable | null> {
  let p = tables.get(file);
  if (!p) {
    p = fetch(browser.runtime.getURL(`/${file}` as '/'))
      .then((r) => r.text())
      .then(parseScriptletTable)
      .catch(() => null);
    tables.set(file, p);
  }
  return p;
}

let runnerIndex: Promise<Record<string, string>> | null = null;

/** Scriptlet name → implementation with a bundled runner (`scriptlets/lib/index.json`). */
export function loadRunnerIndex(): Promise<Record<string, string>> {
  runnerIndex ??= fetch(browser.runtime.getURL('/scriptlets/lib/index.json' as '/'))
    .then((r) => r.json() as Promise<Record<string, string>>)
    .catch(() => ({}));
  return runnerIndex;
}

/**
 * Registration ids embed the version and the build id (a hash of the generated
 * files), so scripts registered by a previous version of the extension (whose
 * files and hosts may differ) are replaced.
 */
const idPrefix = () => `${ID_PREFIX}${browser.runtime.getManifest().version}-${COMPILED.buildId ?? COMPILED.builtAt}:`;

const isSubdomainOf = (host: string, parent: string) => host === parent || host.endsWith(`.${parent}`);

/**
 * Paused hosts that can occur on pages a script matches: a paused host is
 * relevant when it is a host of the script, a subdomain of one, or a parent
 * of one. Limiting exclusions this way means pausing a site only touches the
 * few scripts registered for it.
 */
export function relevantPaused(reg: ScriptletRegistration, pausedHosts: string[]): string[] {
  if (reg.all) return pausedHosts;
  return pausedHosts.filter((p) => reg.hosts.some((h) => isSubdomainOf(p, h) || isSubdomainOf(h, p)));
}

/**
 * For a scope limited to some sites: the hosts where both the script and the
 * scope apply (the narrower of each overlapping pair).
 */
export function overlapHosts(reg: ScriptletRegistration, only: string[]): string[] {
  if (reg.all) return only;
  const out = new Set<string>();
  for (const s of only) {
    for (const h of reg.hosts) {
      if (isSubdomainOf(s, h)) out.add(s);
      else if (isSubdomainOf(h, s)) out.add(h);
    }
  }
  return [...out].sort();
}

/** Content-script registrations for the enabled lists, limited to the sites in `scope`. */
export async function scriptletRegistrations(
  enabledRulesets: string[],
  scope: HostScope,
  clipboardGuard = true,
): Promise<Browser.scripting.RegisteredContentScript[]> {
  const out: Browser.scripting.RegisteredContentScript[] = [];
  const patches = await scriptletPatches();
  for (const list of listsWithScriptlets(enabledRulesets)) {
    const patched = patchedScriptletHosts(patches.get(list.rulesetId));
    for (const reg of await loadManifest(list.rulesetId)) {
      if (!clipboardGuard && isClipboardGuard(reg.file)) continue;
      const matches = scope.all
        ? reg.all ? ['http://*/*', 'https://*/*'] : hostMatchPatterns(reg.hosts)
        : hostMatchPatterns(overlapHosts(reg, scope.hosts));
      if (!matches.length) continue;
      // Sites a filter update changed get this list's calls from `injectScriptletCalls`.
      const updated = reg.all ? [] : patchedHostsFor(reg.hosts, patched);
      out.push({
        id: `${idPrefix()}${reg.file}`,
        js: [reg.file],
        matches,
        excludeMatches: excludePatterns([...(scope.all ? relevantPaused(reg, scope.hosts) : []), ...updated]),
        allFrames: true,
        runAt: 'document_start',
        world: 'MAIN',
        // Persisting tens of thousands of match patterns makes every later
        // registration change take seconds; session-scoped registration takes
        // milliseconds, and the background re-registers on browser startup.
        persistAcrossSessions: false,
      });
    }
  }
  return out;
}

const sameList = (a: string[] = [], b: string[] = []) =>
  a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

/**
 * Brings registered scriptlet scripts in line with the enabled lists and
 * paused sites. Only the difference is applied: registering thousands of
 * match patterns is the slow part, and toggling one list or pausing a site
 * should not redo all of it.
 */
export async function syncScriptlets(enabledRulesets: string[], scope: HostScope, clipboardGuard: boolean): Promise<void> {
  const scripting = browser.scripting;
  const [registered, desired] = await Promise.all([
    scripting.getRegisteredContentScripts(),
    scriptletRegistrations(enabledRulesets, scope, clipboardGuard),
  ]);
  const current = new Map(registered.filter((s) => s.id.startsWith(ID_PREFIX)).map((s) => [s.id, s]));
  const wanted = new Set(desired.map((s) => s.id));

  const remove = [...current.keys()].filter((id) => !wanted.has(id));
  const add = desired.filter((s) => !current.has(s.id));
  const update = desired
    .filter((s) => {
      const c = current.get(s.id);
      return c && (!sameList(c.excludeMatches, s.excludeMatches) || !sameList(c.matches, s.matches));
    })
    .map((s) => ({ id: s.id, js: s.js!, matches: s.matches, excludeMatches: s.excludeMatches }));

  if (remove.length) await scripting.unregisterContentScripts({ ids: remove });
  if (update.length) await scripting.updateContentScripts(update);
  if (add.length) await scripting.registerContentScripts(add);
}

/**
 * Scripts to inject for a navigation because of `entity.*` hosts. A script is
 * skipped when one of its exact hosts already matched (its registered copy
 * runs and handles the entity calls too).
 */
export async function entityScriptlets(hostname: string, enabledRulesets: string[], clipboardGuard = true): Promise<string[]> {
  const candidates = hostCandidates(hostname);
  const entities = candidates.filter((c) => c.endsWith('.*'));
  if (!entities.length) return [];
  const files: string[] = [];
  const patches = await scriptletPatches();
  for (const list of listsWithScriptlets(enabledRulesets)) {
    // On sites a filter update changed, `injectScriptletCalls` runs the list's calls.
    if (patchedHostFor(hostname, patchedScriptletHosts(patches.get(list.rulesetId)))) continue;
    for (const reg of await loadManifest(list.rulesetId)) {
      if (!reg.entities.length || !reg.entities.some((e) => entities.includes(e))) continue;
      if (!clipboardGuard && isClipboardGuard(reg.file)) continue;
      if (reg.hosts.length && matchesAny(hostname, new Set(reg.hosts))) continue;
      files.push(reg.file);
    }
  }
  return files;
}

export async function injectEntityScriptlets(
  frame: FrameTarget,
  hostname: string,
  enabledRulesets: string[],
  clipboardGuard: boolean,
): Promise<void> {
  const files = await entityScriptlets(hostname, enabledRulesets, clipboardGuard);
  if (!files.length) return;
  await browser.scripting
    .executeScript({
      target: injectionTarget(frame),
      files: files as ScriptPublicPath[],
      world: 'MAIN',
      injectImmediately: true,
    })
    .catch(() => {
      /* frame gone or restricted page */
    });
}

/**
 * Generated files that run on a page of `hostname`: those registered for it
 * (its host or a parent domain, or every site) and those injected for its
 * `entity.*` forms. The clipboard guard is left out: it watches every site and
 * changes nothing on the page.
 */
export async function scriptletFilesFor(
  hostname: string,
  enabledRulesets: string[],
): Promise<{ rulesetId: string; file: string }[]> {
  const candidates = hostCandidates(hostname);
  const out: { rulesetId: string; file: string }[] = [];
  const patches = await scriptletPatches();
  for (const list of listsWithScriptlets(enabledRulesets)) {
    const updated = !!patchedHostFor(hostname, patchedScriptletHosts(patches.get(list.rulesetId)));
    for (const reg of await loadManifest(list.rulesetId)) {
      if (updated && !reg.all) continue; // see `updatedScriptletCalls`
      if (isClipboardGuard(reg.file)) continue;
      if (reg.all || reg.hosts.some((h) => candidates.includes(h)) || reg.entities.some((e) => candidates.includes(e))) {
        out.push({ rulesetId: list.rulesetId, file: reg.file });
      }
    }
  }
  return out;
}

// ── Filter updates ──────────────────────────────────────────────────────────

/**
 * Site calls that run on `hostname` for lists whose scriptlets a filter update
 * changed there: the bundled calls of the list's files minus removed ones,
 * plus added ones. Generic calls stay with their registered script.
 */
export async function updatedScriptletCalls(
  hostname: string,
  enabledRulesets: string[],
): Promise<{ rulesetId: string; call: ScriptletCall; host: string }[]> {
  const patches = await scriptletPatches();
  if (!patches.size) return [];
  const candidates = hostCandidates(hostname);
  const out: { rulesetId: string; call: ScriptletCall; host: string }[] = [];
  for (const list of COMPILED.lists) {
    const patch = patches.get(list.rulesetId);
    if (!patch || !enabledRulesets.includes(list.rulesetId)) continue;
    if (!patchedHostFor(hostname, patchedScriptletHosts(patch))) continue;
    const files = list.scriptletFiles
      ? (await loadManifest(list.rulesetId)).filter(
          (reg) => !reg.all && (reg.hosts.some((h) => candidates.includes(h)) || reg.entities.some((e) => candidates.includes(e))),
        )
      : [];
    const loaded = (await Promise.all(files.map((reg) => loadScriptletTable(reg.file)))).filter((t): t is ScriptletTable => !!t);
    for (const c of patchedScriptletCalls(hostname, loaded, patch)) out.push({ rulesetId: list.rulesetId, ...c });
  }
  return out;
}

// ── Frames inside a site (`host>>`) ─────────────────────────────────────────

const frameTables = new Map<string, Promise<ScriptletTable | null>>();

function loadFrameTable(rulesetId: string): Promise<ScriptletTable | null> {
  let p = frameTables.get(rulesetId);
  if (!p) {
    p = fetch(browser.runtime.getURL(`/scriptlets/${rulesetId}.frames.json` as '/'))
      .then((r) => r.json() as Promise<ScriptletTable>)
      .catch(() => null);
    frameTables.set(rulesetId, p);
  }
  return p;
}

/**
 * Calls of the lists' `host>>` filters for a frame of `hostname` inside a page of
 * `site`. A call that the frame's own host has too may run twice, as one that
 * two lists share does.
 */
export async function frameScriptletCalls(
  hostname: string,
  site: string,
  enabledRulesets: string[],
): Promise<{ rulesetId: string; call: ScriptletCall; host: string }[]> {
  const lists = COMPILED.lists.filter((l) => l.frameScriptlets && enabledRulesets.includes(l.rulesetId));
  const loaded = await Promise.all(lists.map((l) => loadFrameTable(l.rulesetId)));
  return loaded.flatMap((table, i) =>
    table ? scriptletCallsFor(table, hostname, site).map(({ call, host }) => ({ rulesetId: lists[i]!.rulesetId, call, host: host! })) : [],
  );
}

// ── Injection of calls ──────────────────────────────────────────────────────

/**
 * Every call the background runs itself in a frame, with the list and the host key
 * it comes from: the user's filters, sites a filter update changed, and `host>>` filters.
 * `clipboardGuard`: whether to keep the lists' clipboard guard; the user's own filters run whatever it says.
 */
export async function injectedScriptletCalls(
  frame: ScriptletFrame,
  enabledRulesets: string[],
  clipboardGuard: boolean,
): Promise<{ rulesetId: string; call: ScriptletCall; host: string | null }[]> {
  const { hostname, site, blank } = frame;
  const [updated, inside, user] = await Promise.all([
    blank ? [] : updatedScriptletCalls(hostname, enabledRulesets),
    site ? frameScriptletCalls(hostname, site, enabledRulesets) : [],
    activeUserView().then((view) => userFrameCalls(view, frame)),
  ]);
  const listed = [...updated, ...inside];
  return [...(clipboardGuard ? listed : listed.filter((c) => !isClipboardGuardCall(c.call))), ...user];
}

/**
 * Whether a frame still shows the host its calls were looked up for. Firefox before
 * 153 has no document ids: a frame's number stays the same when it moves on, and a
 * page may create an empty frame and point it at another host at once. Calls meant
 * for the empty frame would then run on that host, even a paused or excepted one.
 */
async function isStillThere({ tabId, frameId, documentId }: FrameTarget, place: ScriptletFrame): Promise<boolean> {
  if (documentId || frameId === 0) return true;
  const now = await browser.webNavigation.getFrame({ tabId, frameId }).catch(() => null);
  return !!now && webHostname(now.url) === (place.blank ? null : place.hostname);
}

/** Runs the calls of `injectedScriptletCalls` in a frame. Call it once per document (see `scriptlet-runner.ts`). */
export async function injectScriptletCalls(
  frame: FrameTarget,
  place: ScriptletFrame,
  enabledRulesets: string[],
  clipboardGuard: boolean,
): Promise<void> {
  const calls = await injectedScriptletCalls(place, enabledRulesets, clipboardGuard);
  if (calls.length) await runScriptletCalls(frame, place, calls.map((c) => c.call));
}

/**
 * Runs scriptlet calls in a frame's main world through the bundled code-only
 * runners (`scriptlets/lib/<fn>.js`): the calls are data, the code is always
 * the packaged AdGuard Scriptlets implementation.
 */
async function runScriptletCalls(frame: FrameTarget, place: ScriptletFrame, calls: readonly ScriptletCall[]): Promise<void> {
  const index = await loadRunnerIndex();
  const batches: Record<string, ScriptletCall[]> = {};
  const seen = new Set<string>();
  for (const call of calls) {
    const fn = index[call[0]];
    const key = JSON.stringify(call);
    if (!fn || seen.has(key)) continue;
    seen.add(key);
    (batches[fn] ??= []).push(call);
  }
  const fns = Object.keys(batches);
  if (!fns.length || !(await isStillThere(frame, place))) return;
  const injection = { target: injectionTarget(frame), world: 'MAIN', injectImmediately: true } as const;
  await Promise.all([
    browser.scripting.executeScript({ ...injection, func: handOver, args: [RUNNER_GLOBAL, RUN_KEY, batches, place.hostname] }),
    browser.scripting.executeScript({
      ...injection,
      files: [...fns.map((fn) => `/scriptlets/lib/${fn}.js`), `/${RUN_FILE}`] as ScriptPublicPath[],
    }),
  ]).catch(() => {
    /* frame gone or restricted page */
  });
}
