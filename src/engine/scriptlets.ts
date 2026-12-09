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
 * Paused sites are excluded in both paths. Registrations are session-scoped
 * (re-created on browser startup) because persisting their match patterns
 * makes each change take seconds.
 */
import { browser } from 'wxt/browser';
import type { ScriptPublicPath } from 'wxt/utils/inject-script';
import { COMPILED, type CompiledList, type ScriptletRegistration } from '../lists/compiled';
import { excludePatterns, hostCandidates, injectionTarget, matchesAny, type FrameTarget } from './cosmetic';

const ID_PREFIX = 'velum-sl:';
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const HOST_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

/** One match pattern per host; `*.host` also matches the host itself. */
export function hostMatchPatterns(hosts: Iterable<string>): string[] {
  const out: string[] = [];
  for (const h of hosts) {
    if (IPV4_RE.test(h)) out.push(`*://${h}/*`);
    else if (HOST_RE.test(h)) out.push(`*://*.${h}/*`);
  }
  return out;
}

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

/**
 * Registration ids embed the build time, so scripts registered by a previous
 * version of the extension (whose files and hosts may differ) are replaced.
 */
const idPrefix = () => `${ID_PREFIX}${COMPILED.builtAt}:`;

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

/** Content-script registrations for the enabled lists. */
export async function scriptletRegistrations(
  enabledRulesets: string[],
  pausedHosts: string[],
): Promise<Browser.scripting.RegisteredContentScript[]> {
  const out: Browser.scripting.RegisteredContentScript[] = [];
  for (const list of listsWithScriptlets(enabledRulesets)) {
    for (const reg of await loadManifest(list.rulesetId)) {
      const matches = reg.all ? ['http://*/*', 'https://*/*'] : hostMatchPatterns(reg.hosts);
      if (!matches.length) continue;
      out.push({
        id: `${idPrefix()}${reg.file}`,
        js: [reg.file],
        matches,
        excludeMatches: excludePatterns(relevantPaused(reg, pausedHosts)),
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
export async function syncScriptlets(enabledRulesets: string[], pausedHosts: string[]): Promise<void> {
  const scripting = browser.scripting;
  const [registered, desired] = await Promise.all([
    scripting.getRegisteredContentScripts(),
    scriptletRegistrations(enabledRulesets, pausedHosts),
  ]);
  const current = new Map(registered.filter((s) => s.id.startsWith(ID_PREFIX)).map((s) => [s.id, s]));
  const wanted = new Set(desired.map((s) => s.id));

  const remove = [...current.keys()].filter((id) => !wanted.has(id));
  const add = desired.filter((s) => !current.has(s.id));
  const update = desired
    .filter((s) => current.has(s.id) && !sameList(current.get(s.id)!.excludeMatches, s.excludeMatches))
    .map((s) => ({ id: s.id, js: s.js!, excludeMatches: s.excludeMatches }));

  if (remove.length) await scripting.unregisterContentScripts({ ids: remove });
  if (update.length) await scripting.updateContentScripts(update);
  if (add.length) await scripting.registerContentScripts(add);
}

/**
 * Scripts to inject for a navigation because of `entity.*` hosts. A script is
 * skipped when one of its exact hosts already matched (its registered copy
 * runs and handles the entity calls too).
 */
export async function entityScriptlets(hostname: string, enabledRulesets: string[]): Promise<string[]> {
  const candidates = hostCandidates(hostname);
  const entities = candidates.filter((c) => c.endsWith('.*'));
  if (!entities.length) return [];
  const files: string[] = [];
  for (const list of listsWithScriptlets(enabledRulesets)) {
    for (const reg of await loadManifest(list.rulesetId)) {
      if (!reg.entities.length || !reg.entities.some((e) => entities.includes(e))) continue;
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
): Promise<void> {
  const files = await entityScriptlets(hostname, enabledRulesets);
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
