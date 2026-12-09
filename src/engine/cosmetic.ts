/**
 * Cosmetic filtering (element hiding).
 *
 * - Generic selectors: one registered content script per sync. Selectors with
 *   no class or id to wait for ship as precompiled CSS files that the browser
 *   injects natively at document_start. The rest are applied lazily: the
 *   script `generic.js` reports the classes and ids each frame uses, and the
 *   background inserts only the selectors filed under them, minus those lifted
 *   for the site (see `generic.ts`).
 * - Site-specific selectors: looked up per frame on navigation commit and
 *   injected with `scripting.insertCSS` as a USER-origin sheet, which page
 *   styles cannot override.
 * - Site-specific procedural selectors (`:has-text`, `:upward`, `:remove()`…):
 *   on navigation commit, and only for sites that have any, the small content
 *   script `procedural.js` is injected into the frame and given the selectors.
 */
import { browser } from 'wxt/browser';
import { COMPILED, type CompiledList, type SpecificSelectors } from '../lists/compiled';
import type { HostScope } from '../storage/settings';
import { ANY_KEY, lazySelectors, type LazyGeneric } from './generic';
import { patchAdds, patchedAt, patchSelectors } from './updates-core';
import { listPatch, onUpdateChange } from './updates-data';
import { liftedOn, userGenericOff, userGenericSelectors, userSiteSelectors, type UserView } from './user-filters-core';
import { activeUserView } from './user-filters-data';

const GENERIC_SCRIPT_ID = 'velum-generic-cosmetics';

/**
 * A committed document. Injecting by `documentId` (when the browser provides
 * one) targets exactly the document that committed, never the frame's
 * previous or initial empty document.
 */
export interface FrameTarget {
  tabId: number;
  frameId: number;
  documentId?: string;
}

export function injectionTarget({ tabId, frameId, documentId }: FrameTarget) {
  return documentId ? { tabId, documentIds: [documentId] } : { tabId, frameIds: [frameId] };
}
const HOST_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

/** Host plus parent domains, and `name.*` entity forms (e.g. `google.*`). */
export function hostCandidates(hostname: string): string[] {
  const labels = hostname.toLowerCase().replace(/\.$/, '').split('.');
  const out: string[] = [];
  for (let i = 0; i < labels.length - 1; i++) out.push(labels.slice(i).join('.'));
  // Entities: strip one or two trailing labels (covers .com and .co.uk).
  for (let i = 0; i < labels.length; i++) {
    for (const k of [1, 2]) {
      if (labels.length - i - k >= 1) out.push(`${labels.slice(i, labels.length - k).join('.')}.*`);
    }
  }
  return out;
}

export function matchesAny(hostname: string, hosts: ReadonlySet<string>): boolean {
  return hostCandidates(hostname).some((h) => hosts.has(h));
}

/** `*://host/*` and `*://*.host/*` for each valid host. */
export function excludePatterns(hosts: Iterable<string>): string[] {
  const out: string[] = [];
  for (const h of new Set(hosts)) {
    if (!HOST_RE.test(h)) continue;
    out.push(`*://${h}/*`, `*://*.${h}/*`);
  }
  return out;
}

const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** One match pattern per host; `*.host` also matches the host itself. */
export function hostMatchPatterns(hosts: Iterable<string>): string[] {
  const out: string[] = [];
  for (const h of new Set(hosts)) {
    if (IPV4_RE.test(h)) out.push(`*://${h}/*`);
    else if (HOST_RE.test(h)) out.push(`*://*.${h}/*`);
  }
  return out;
}

/** Whether a page on `hostname` is in `scope`. */
export function inScope(hostname: string, scope: HostScope): boolean {
  return matchesAny(hostname, new Set(scope.hosts)) !== scope.all;
}

function enabledLists(enabledRulesets: string[]): CompiledList[] {
  return COMPILED.lists.filter((l) => enabledRulesets.includes(l.rulesetId));
}

/**
 * Registers generic element hiding for the enabled lists on the sites in
 * `scope`. The user's filters add `generic.js` when they have generic hiding,
 * and their `$generichide` sites are left out.
 */
export async function syncGenericCosmetics(enabledRulesets: string[], scope: HostScope, user: UserView): Promise<void> {
  const lists = enabledLists(enabledRulesets);
  const css = lists.filter((l) => l.genericSelectors > 0).map((l) => `cosmetic/${l.rulesetId}.css`);
  const userGeneric = user.sources.some((s) => Object.keys(s.data.generic).length > 0);
  const js = userGeneric || lists.some((l) => l.lazyGenericSelectors > 0) ? ['generic.js'] : [];
  const listExceptions = [...lists.flatMap((l) => [...l.genericHideHosts, ...l.elemHideHosts]), ...user.noGeneric];
  const matches = scope.all ? ['http://*/*', 'https://*/*'] : hostMatchPatterns(scope.hosts);
  const exclude = excludePatterns(scope.all ? [...scope.hosts, ...listExceptions] : listExceptions);

  const [current] = await browser.scripting.getRegisteredContentScripts({ ids: [GENERIC_SCRIPT_ID] });
  if ((!css.length && !js.length) || !matches.length) {
    if (current) await browser.scripting.unregisterContentScripts({ ids: [GENERIC_SCRIPT_ID] });
    return;
  }
  const same = (a: string[] = [], b: string[] = []) => a.length === b.length && a.every((x, i) => x === b[i]);
  // Re-registering parses every stylesheet again (seconds); skip when unchanged.
  if (
    current &&
    same(current.css, css) &&
    same(current.js, js) &&
    same(current.matches, matches) &&
    same(current.excludeMatches, exclude)
  )
    return;
  const script = {
    id: GENERIC_SCRIPT_ID,
    matches,
    excludeMatches: exclude,
    allFrames: true,
    runAt: 'document_start' as const,
    persistAcrossSessions: true,
    // The browser requires at least one of `css` and `js`, and no empty list.
    ...(js.length ? (css.length ? { css, js } : { js }) : { css }),
  };
  // An update keeps fields it is not given, so dropping `css` or `js` takes a re-registration.
  const sameShape = current && !!current.css?.length === !!css.length && !!current.js?.length === !!js.length;
  if (sameShape) await browser.scripting.updateContentScripts([script]);
  else {
    if (current) await browser.scripting.unregisterContentScripts({ ids: [GENERIC_SCRIPT_ID] });
    await browser.scripting.registerContentScripts([script]);
  }
}

// ── Lazy generic ────────────────────────────────────────────────────────────

/** Messages from `generic.js`. */
export interface GenericMessage {
  type: 'generic:keys';
  /** Classes (`.name`) and ids (`#name`) newly seen in the frame. */
  keys: string[];
  /** Also apply the selectors that wait for no key (first report of a frame). */
  any?: boolean;
  /** Cookie auto-reject has settled in the frame (or never ran there). */
  settled?: boolean;
  /** Only the cookie-notice lists, held back until auto-reject settled. */
  consentOnly?: boolean;
}

export const isGenericMessage = (m: unknown): m is GenericMessage =>
  (m as Partial<GenericMessage> | null)?.type === 'generic:keys' && Array.isArray((m as GenericMessage).keys);

const lazyCache = new Map<string, Promise<LazyGeneric>>();
/** Lazy generic data with the filter update in effect applied. */
const patchedLazyCache = new Map<string, Promise<LazyGeneric>>();
onUpdateChange(() => patchedLazyCache.clear());

function loadLazy(rulesetId: string): Promise<LazyGeneric> {
  let p = lazyCache.get(rulesetId);
  if (!p) {
    p = fetch(browser.runtime.getURL(`/cosmetic/${rulesetId}.generic.json` as '/'))
      .then((r) => r.json() as Promise<LazyGeneric>)
      .catch(() => ({ keyed: {}, except: {} }));
    lazyCache.set(rulesetId, p);
  }
  return p;
}

function loadPatchedLazy(rulesetId: string): Promise<LazyGeneric> {
  let p = patchedLazyCache.get(rulesetId);
  if (!p) {
    p = Promise.all([loadLazy(rulesetId), listPatch(rulesetId)]).then(([base, patch]) =>
      patch?.generic || patch?.genericExcept
        ? { keyed: patchSelectors(base.keyed, patch.generic), except: patchSelectors(base.except, patch.genericExcept) }
        : base,
    );
    patchedLazyCache.set(rulesetId, p);
  }
  return p;
}

/**
 * A hiding selector and where it comes from: the list, and for site-specific
 * selectors the host (or `entity.*`) it is filed under (null for generic ones).
 */
export interface SourcedSelector {
  rulesetId: string;
  host: string | null;
  selector: string;
}

/** One rule per selector: an unsupported selector then only voids itself. */
const hidingCss = (selectors: Iterable<string>) =>
  [...new Set(selectors)].map((sel) => `${sel}{display:none!important}`).join('\n');

/**
 * The lazily applied generic selectors of `rulesetIds` filed under `keys`
 * (plus `ANY_KEY` when `any`), minus those lifted for `hostname` and lists
 * whose generic hiding is off there (`$generichide`, `$elemhide`).
 */
export async function lazyGenericSelectors(
  hostname: string,
  rulesetIds: string[],
  keys: string[],
  any = false,
  /** Also the user's own generic hiding (not when only the held cookie-notice lists are asked for). */
  withUser = false,
): Promise<SourcedSelector[]> {
  const candidates = hostCandidates(hostname);
  const lookup = any ? [...keys, ANY_KEY] : keys;
  const user = await activeUserView();
  if (userGenericOff(user, hostname)) return [];
  const lifted = liftedOn(user, hostname);
  const out: SourcedSelector[] = [];
  for (const list of enabledLists(rulesetIds)) {
    if (genericOff(list, hostname)) continue;
    if (!list.lazyGenericSelectors && !patchAdds((await listPatch(list.rulesetId))?.generic)) continue;
    for (const selector of lazySelectors(await loadPatchedLazy(list.rulesetId), lookup, candidates)) {
      if (!lifted.has(selector)) out.push({ rulesetId: list.rulesetId, host: null, selector });
    }
  }
  if (withUser) out.push(...userGenericSelectors(user, hostname, keys, any));
  return out;
}

/** Whether a list's generic hiding is off on a site (`$generichide`, `$elemhide`). */
function genericOff(list: CompiledList, hostname: string): boolean {
  const off = [...list.genericHideHosts, ...list.elemHideHosts];
  return off.length > 0 && matchesAny(hostname, new Set(off));
}

export async function lazyGenericCss(hostname: string, rulesetIds: string[], keys: string[], any = false, withUser = false): Promise<string> {
  return hidingCss((await lazyGenericSelectors(hostname, rulesetIds, keys, any, withUser)).map((s) => s.selector));
}

const staticCache = new Map<string, Promise<string[]>>();

/** Selectors of `cosmetic/<rulesetId>.css`, the static generic stylesheet. */
function loadStatic(rulesetId: string): Promise<string[]> {
  let p = staticCache.get(rulesetId);
  if (!p) {
    p = fetch(browser.runtime.getURL(`/cosmetic/${rulesetId}.css` as '/'))
      .then((r) => r.text())
      .then(parseHidingCss)
      .catch(() => []);
    staticCache.set(rulesetId, p);
  }
  return p;
}

/**
 * Selectors of a stylesheet written by the compiler's `toHidingCss`: groups of
 * selectors, one per line and comma-separated, each closed by a
 * `{display:none!important}` line.
 */
export function parseHidingCss(css: string): string[] {
  const out: string[] = [];
  for (const line of css.split('\n')) {
    if (!line || line.startsWith('{')) continue;
    out.push(line.endsWith(',') ? line.slice(0, -1) : line);
  }
  return out;
}

/**
 * Generic selectors the browser applies on `hostname` from the static
 * stylesheets (registered with the generic content script, which leaves out
 * sites where a list's generic hiding is off).
 */
export async function staticGenericSelectors(hostname: string, rulesetIds: string[]): Promise<SourcedSelector[]> {
  const out: SourcedSelector[] = [];
  for (const list of enabledLists(rulesetIds)) {
    if (!list.genericSelectors || genericOff(list, hostname)) continue;
    for (const selector of await loadStatic(list.rulesetId)) out.push({ rulesetId: list.rulesetId, host: null, selector });
  }
  return out;
}

export async function injectLazyGeneric(
  frame: FrameTarget,
  hostname: string,
  rulesetIds: string[],
  keys: string[],
  any = false,
  withUser = false,
): Promise<void> {
  const css = await lazyGenericCss(hostname, rulesetIds, keys, any, withUser);
  if (!css) return;
  await browser.scripting.insertCSS({ target: injectionTarget(frame), css, origin: 'USER' }).catch(() => {
    /* frame gone or restricted page */
  });
}

// ── Site-specific ───────────────────────────────────────────────────────────

const specificCache = new Map<string, Promise<SpecificSelectors>>();

function loadSelectors(file: string): Promise<SpecificSelectors> {
  let p = specificCache.get(file);
  if (!p) {
    p = fetch(browser.runtime.getURL(`/cosmetic/${file}` as '/'))
      .then((r) => r.json() as Promise<SpecificSelectors>)
      .catch(() => ({}));
    specificCache.set(file, p);
  }
  return p;
}

const loadSpecific = (rulesetId: string) => loadSelectors(`${rulesetId}.json`);

/** Site-specific selectors of the files `cosmetic/<rulesetId><suffix>` for a hostname across the enabled lists. */
async function siteSelectors(
  hostname: string,
  enabledRulesets: string[],
  suffix: '.json' | '.procedural.json',
): Promise<SourcedSelector[]> {
  const candidates = hostCandidates(hostname);
  // Selectors the user lifted on the site (`example.com#@#.ad`) apply from no list.
  const lifted = liftedOn(await activeUserView(), hostname);
  const out: SourcedSelector[] = [];
  for (const list of enabledLists(enabledRulesets)) {
    const patch = (await listPatch(list.rulesetId))?.[suffix === '.json' ? 'specific' : 'procedural'];
    if (!(suffix === '.json' ? list.specificHosts : list.proceduralHosts) && !patchAdds(patch)) continue;
    if (list.elemHideHosts.length && matchesAny(hostname, new Set(list.elemHideHosts))) continue;
    const map = await loadSelectors(`${list.rulesetId}${suffix}`);
    for (const host of candidates) {
      for (const selector of patchedAt(map, patch, host)) {
        if (!lifted.has(selector)) out.push({ rulesetId: list.rulesetId, host, selector });
      }
    }
  }
  return out;
}

/** Site-specific selectors for a hostname across the enabled lists. */
export const specificSelectors = (hostname: string, enabledRulesets: string[]) =>
  siteSelectors(hostname, enabledRulesets, '.json');

/** Site-specific CSS for a hostname across the enabled lists. */
export async function specificCss(hostname: string, enabledRulesets: string[]): Promise<string> {
  return hidingCss((await specificSelectors(hostname, enabledRulesets)).map((s) => s.selector));
}

export async function injectSpecific(frame: FrameTarget, hostname: string, enabledRulesets: string[]): Promise<void> {
  const css = await specificCss(hostname, enabledRulesets);
  if (!css) return;
  await browser.scripting
    .insertCSS({ target: injectionTarget(frame), css, origin: 'USER' })
    .catch(() => {
      /* frame gone or restricted page */
    });
}

// ── Procedural ──────────────────────────────────────────────────────────────

/** Site-specific procedural selectors for a hostname across the enabled lists. */
export const sourcedProceduralSelectors = (hostname: string, enabledRulesets: string[]) =>
  siteSelectors(hostname, enabledRulesets, '.procedural.json');

export async function proceduralSelectors(hostname: string, enabledRulesets: string[]): Promise<string[]> {
  return [...new Set((await sourcedProceduralSelectors(hostname, enabledRulesets)).map((s) => s.selector))];
}

export async function injectProcedural(frame: FrameTarget, hostname: string, enabledRulesets: string[]): Promise<void> {
  const selectors = await proceduralSelectors(hostname, enabledRulesets);
  if (!selectors.length) return;
  const target = injectionTarget(frame);
  try {
    await browser.scripting.executeScript({ target, files: ['/procedural.js'], injectImmediately: true });
    await browser.scripting.executeScript({
      target,
      injectImmediately: true,
      args: [selectors],
      func: (s: string[]) => (globalThis as { __velumProcedural?: (s: string[]) => void }).__velumProcedural?.(s),
    });
  } catch {
    /* frame gone or restricted page */
  }
}

// ── The user's own filters ──────────────────────────────────────────────────

/** Site-specific hiding of the user's filters (“My filters”, subscriptions) on `hostname`. */
export async function userSpecificSelectors(hostname: string): Promise<SourcedSelector[]> {
  return userSiteSelectors(await activeUserView(), hostname, 'specific');
}

/** Procedural hiding of the user's filters on `hostname`. */
export async function userProceduralSelectors(hostname: string): Promise<SourcedSelector[]> {
  return userSiteSelectors(await activeUserView(), hostname, 'procedural');
}

/**
 * Applies the site-specific and procedural hiding of the user's filters to a
 * committed frame. Their generic hiding arrives with the lazy generic hiding.
 */
export async function injectUserCosmetics(frame: FrameTarget, hostname: string): Promise<void> {
  const [specific, procedural] = await Promise.all([userSpecificSelectors(hostname), userProceduralSelectors(hostname)]);
  const target = injectionTarget(frame);
  const css = hidingCss(specific.map((s) => s.selector));
  try {
    if (css) await browser.scripting.insertCSS({ target, css, origin: 'USER' });
    if (procedural.length) {
      await browser.scripting.executeScript({ target, files: ['/procedural.js'], injectImmediately: true });
      await browser.scripting.executeScript({
        target,
        injectImmediately: true,
        args: [[...new Set(procedural.map((s) => s.selector))]],
        func: (s: string[]) => (globalThis as { __velumProcedural?: (s: string[]) => void }).__velumProcedural?.(s),
      });
    }
  } catch {
    /* frame gone or restricted page */
  }
}
