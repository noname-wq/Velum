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
 * Sites outside the scope (paused, Relaxed level, turned off) are excluded in both paths. Registrations are session-scoped
 * (re-created on browser startup) because persisting their match patterns
 * makes each change take seconds.
 */
import { browser } from 'wxt/browser';
import type { ScriptPublicPath } from 'wxt/utils/inject-script';
import { COMPILED, type CompiledList, type ScriptletRegistration } from '../lists/compiled';
import type { HostScope } from '../storage/settings';
import { excludePatterns, hostCandidates, hostMatchPatterns, injectionTarget, matchesAny, type FrameTarget } from './cosmetic';

export { hostMatchPatterns };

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
): Promise<Browser.scripting.RegisteredContentScript[]> {
  const out: Browser.scripting.RegisteredContentScript[] = [];
  for (const list of listsWithScriptlets(enabledRulesets)) {
    for (const reg of await loadManifest(list.rulesetId)) {
      const matches = scope.all
        ? reg.all ? ['http://*/*', 'https://*/*'] : hostMatchPatterns(reg.hosts)
        : hostMatchPatterns(overlapHosts(reg, scope.hosts));
      if (!matches.length) continue;
      out.push({
        id: `${idPrefix()}${reg.file}`,
        js: [reg.file],
        matches,
        excludeMatches: scope.all ? excludePatterns(relevantPaused(reg, scope.hosts)) : [],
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
export async function syncScriptlets(enabledRulesets: string[], scope: HostScope): Promise<void> {
  const scripting = browser.scripting;
  const [registered, desired] = await Promise.all([
    scripting.getRegisteredContentScripts(),
    scriptletRegistrations(enabledRulesets, scope),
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

/**
 * Generated files that run on a page of `hostname`: those registered for it
 * (its host or a parent domain, or every site) and those injected for its
 * `entity.*` forms.
 */
export async function scriptletFilesFor(
  hostname: string,
  enabledRulesets: string[],
): Promise<{ rulesetId: string; file: string }[]> {
  const candidates = hostCandidates(hostname);
  const out: { rulesetId: string; file: string }[] = [];
  for (const list of listsWithScriptlets(enabledRulesets)) {
    for (const reg of await loadManifest(list.rulesetId)) {
      if (reg.all || reg.hosts.some((h) => candidates.includes(h)) || reg.entities.some((e) => candidates.includes(e))) {
        out.push({ rulesetId: list.rulesetId, file: reg.file });
      }
    }
  }
  return out;
}
