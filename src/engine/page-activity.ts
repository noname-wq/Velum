/**
 * Page activity, read side: computed on demand for the request log's
 * “On this page” view (dashboard and DevTools panel; Firefox's panel, which has
 * no `scripting`, has the background compute it: `request-log-relay.ts`).
 *
 * For every frame of the tab it works out, with the same scopes and lookups
 * the background uses to inject, which hiding rules apply and which scriptlet
 * calls run. A small probe (`entrypoints/activity.ts`) reports the classes and
 * ids each frame uses and counts the elements each hiding rule matches. The
 * result is shown and dropped: it is never stored or sent anywhere. Cookie
 * banners come from the session record of auto-reject (`consent-log.ts`).
 */
import { browser } from 'wxt/browser';
import { isExtension, kv } from '../platform/ext';
import { getSettings, getSites, userHidingFor, type HostScope } from '../storage/settings';
import { ENGINE_KEY, type EngineStatus } from './rulesets';
import {
  lazyGenericSelectors,
  sourcedProceduralSelectors,
  specificSelectors,
  staticGenericSelectors,
  userProceduralSelectors,
  userSpecificSelectors,
  type SourcedSelector,
} from './cosmetic';
import { inScope, scriptletFrame, type ScriptletFrame } from './host-patterns';
import { activeUserView } from './user-filters-data';
import { injectedScriptletCalls, loadScriptletTable, scriptletFilesFor } from './scriptlets';
import { hidingLists, pageScopes, webHostname } from './scopes';
import { consentKey, type ConsentState, type PageConsent } from './consent-log-core';
import { logRelay } from './request-log-relay-core';
import {
  htmlHitsKey,
  addHidingHit,
  addScriptletHit,
  hidingFilter,
  MAX_FRAMES,
  scriptletCallsFor,
  scriptletFilter,
  sortHiding,
  type FrameActivity,
  type HidingHit,
  type HidingKind,
  type PageActivity,
  type ScriptletHit,
  type ActivityProbe,
} from './page-activity-core';

type Probe = { __velumActivity?: ActivityProbe };

const loadTable = loadScriptletTable;

async function probe<T>(tabId: number, frameId: number, func: (...args: never[]) => T, args: unknown[] = []): Promise<T | null> {
  try {
    const [res] = await browser.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      func: func as () => T,
      args: args as [],
    });
    return (res?.result as T | undefined) ?? null;
  } catch {
    return null;
  }
}

interface Tagged extends SourcedSelector {
  kind: HidingKind;
}

/** Hiding rules matching elements in one frame. */
async function frameHiding(tabId: number, frameId: number, host: string, enabled: string[], cosmetics: boolean, user: string[]) {
  try {
    await browser.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, files: ['/activity.js'] });
  } catch {
    return { checked: 0, hits: [] as (Tagged & { count: number })[] };
  }
  const tag = (kind: HidingKind) => (list: SourcedSelector[]) => list.map((s): Tagged => ({ ...s, kind }));
  const rules: Tagged[] = user.map((selector) => ({ kind: 'user', rulesetId: '', host, selector }));
  if (cosmetics) {
    const keys = (await probe(tabId, frameId, () => (globalThis as Probe).__velumActivity?.keys() ?? [])) ?? [];
    const parts = await Promise.all([
      specificSelectors(host, enabled).then(tag('specific')),
      sourcedProceduralSelectors(host, enabled).then(tag('procedural')),
      staticGenericSelectors(host, enabled).then(tag('generic')),
      lazyGenericSelectors(host, enabled, keys, true, true).then(tag('generic')),
      // The user's own filters (“My filters”, subscriptions).
      userSpecificSelectors(host).then(tag('specific')),
      userProceduralSelectors(host).then(tag('procedural')),
    ]);
    rules.push(...parts.flat());
  }
  const css = rules.filter((r) => r.kind !== 'procedural');
  const procedural = rules.filter((r) => r.kind === 'procedural');
  const counts = await probe(
    tabId,
    frameId,
    (c: string[], p: string[]) => (globalThis as Probe).__velumActivity?.count(c, p) ?? null,
    [css.map((r) => r.selector), procedural.map((r) => r.selector)],
  );
  if (!counts) return { checked: 0, hits: [] };
  const hits = [
    ...css.map((r, i) => ({ ...r, count: counts.css[i] ?? 0 })),
    ...procedural.map((r, i) => ({ ...r, count: counts.procedural[i] ?? 0 })),
  ].filter((r) => r.count > 0);
  return { checked: rules.length, hits };
}

/** Scriptlet calls that run in a frame. */
async function frameScriptlets(place: ScriptletFrame, enabled: string[]) {
  const host = place.hostname;
  const out: Omit<ScriptletHit, 'hosts'>[] = [];
  for (const { rulesetId, file } of place.blank ? [] : await scriptletFilesFor(host, enabled)) {
    const table = await loadTable(file);
    if (!table) continue;
    for (const { call, host: key } of scriptletCallsFor(table, host)) {
      const [name, ...args] = call;
      out.push({ rulesetId, name, args, filter: scriptletFilter(call, key) });
    }
  }
  // The calls the background injects itself; the clipboard guard is never listed.
  for (const { rulesetId, call, host: key } of await injectedScriptletCalls(place, enabled, false)) {
    const [name, ...args] = call;
    out.push({ rulesetId, name, args, filter: scriptletFilter(call, key) });
  }
  return out;
}

/** Cookie banners recorded for a tab, and whether auto-reject runs on `topHost`. */
async function consentOf(tabId: number, topHost: string, autoReject: HostScope): Promise<PageConsent> {
  const key = consentKey(tabId);
  const state = (await browser.storage.session.get(key))[key] as ConsentState | undefined;
  return { on: inScope(topHost, autoReject), hits: state?.hits ?? [] };
}

/** The cookie banners of the page in a tab now, without scanning it; null when the tab shows no web page. */
export async function readPageConsent(tabId: number): Promise<PageConsent | null> {
  if (!isExtension) return demoActivity().consent;
  if (logRelay()) return browser.runtime.sendMessage({ type: 'log:consent', tabId }).then((r) => (r ?? null) as PageConsent | null, () => null);
  const top = await browser.webNavigation.getFrame({ tabId, frameId: 0 }).catch(() => null);
  const host = webHostname(top?.url);
  if (!host) return null;
  const [sites, settings] = await Promise.all([getSites(), getSettings()]);
  return consentOf(tabId, host, (await pageScopes(sites, settings)).autoReject);
}

/** What Velum hides and runs on the page in a tab now, or null when the tab shows no web page. */
export async function readPageActivity(tabId: number): Promise<PageActivity | null> {
  if (!isExtension) return demoActivity();
  if (logRelay()) return browser.runtime.sendMessage({ type: 'log:activity', tabId }).then((r) => (r ?? null) as PageActivity | null, () => null);
  const all = (await browser.webNavigation.getAllFrames({ tabId }).catch(() => null)) ?? [];
  const top = all.find((f) => f.frameId === 0);
  const topHost = webHostname(top?.url);
  if (!top || !topHost) return null;

  const [engine, sites, settings] = await Promise.all([
    kv.get<EngineStatus | null>(ENGINE_KEY, null),
    getSites(),
    getSettings(),
  ]);
  const enabled = engine?.enabled ?? [];
  const [scope, user] = await Promise.all([pageScopes(sites, settings), activeUserView()]);
  const active = enabled.length > 0 || user.sources.length > 0;

  const web = all
    .map((f) => ({ frameId: f.frameId, host: webHostname(f.url) }))
    .filter((f): f is { frameId: number; host: string } => !!f.host)
    .sort((a, b) => a.frameId - b.frameId);
  const scanned = web.slice(0, MAX_FRAMES);
  const frames: FrameActivity[] = scanned.map(({ frameId, host }) => ({
    frameId,
    host,
    cosmetics: active && inScope(host, scope.cosmetics),
    scriptlets: active && inScope(host, scope.scriptlets),
  }));
  // Scriptlets are worked out without reading the frame, so frames without an address of their own are looked at too.
  const skipped = new Set(web.slice(MAX_FRAMES).map((f) => f.frameId));
  const running = active
    ? all.filter((f) => !skipped.has(f.frameId)).flatMap((f) => scriptletFrame(f, all, scope.scriptlets) ?? [])
    : [];

  const hidingFrom = hidingLists(enabled, scope, topHost);
  const hiding = new Map<string, HidingHit>();
  const scriptlets = new Map<string, ScriptletHit>();
  let checked = 0;
  await Promise.all([
    ...running.map(async (f) => {
      for (const c of await frameScriptlets(f, enabled)) addScriptletHit(scriptlets, c, f.hostname);
    }),
    ...frames.map(async (f) => {
      // The user's own rules apply to the top frame of their host only.
      const user = f.frameId === 0 ? userHidingFor(sites, f.host) : [];
      const found = f.cosmetics || user.length ? await frameHiding(tabId, f.frameId, f.host, hidingFrom, f.cosmetics, user) : null;
      checked += found?.checked ?? 0;
      for (const r of found?.hits ?? []) {
        addHidingHit(
          hiding,
          {
            kind: r.kind,
            ...(r.kind === 'user' ? {} : { rulesetId: r.rulesetId }),
            selector: r.selector,
            filter: hidingFilter(r.selector, r.kind === 'user' ? f.host : r.host),
            count: r.count,
          },
          f.host,
        );
      }
    }),
  ]);

  if (import.meta.env.FIREFOX) {
    const key = htmlHitsKey(tabId);
    const removed = (await browser.storage.session.get(key))[key] as HidingHit[] | undefined;
    for (const h of removed ?? []) hiding.set(`${h.kind}\n${h.rulesetId}\n${h.filter}`, h);
  }

  return {
    pageUrl: top.url,
    at: Date.now(),
    frames,
    framesSkipped: web.length - scanned.length,
    hiding: sortHiding(hiding.values()),
    scriptlets: [...scriptlets.values()],
    consent: await consentOf(tabId, topHost, scope.autoReject),
    checked,
  };
}

// ── Demo data for the design preview ────────────────────────────────────────
function demoActivity(): PageActivity {
  const host = 'news.example.com';
  return {
    pageUrl: 'https://news.example.com/world/article',
    at: Date.now(),
    frames: [{ frameId: 0, host, cosmetics: true, scriptlets: true }],
    framesSkipped: 0,
    checked: 1342,
    consent: { on: true, hits: [{ cmp: 'Onetrust', outcome: 'rejected', frameId: 0, host }] },
    hiding: [
      { kind: 'user', selector: 'aside.newsletter', filter: `${host}##aside.newsletter`, count: 1, hosts: [host] },
      { kind: 'specific', rulesetId: 'ads-easylist', selector: '.article-sponsor', filter: 'example.com##.article-sponsor', count: 2, hosts: [host] },
      { kind: 'procedural', rulesetId: 'ads-ubo-filters', selector: '.teaser:has-text(Sponsored)', filter: 'example.com##.teaser:has-text(Sponsored)', count: 3, hosts: [host] },
      { kind: 'generic', rulesetId: 'ads-easylist', selector: '.ad-slot', filter: '##.ad-slot', count: 4, hosts: [host] },
      { kind: 'generic', rulesetId: 'annoyances-adguard-cookies', selector: '#cookie-banner', filter: '###cookie-banner', count: 1, hosts: [host] },
    ],
    scriptlets: [
      { rulesetId: 'ads-ubo-filters', name: 'ubo-set-constant', args: ['adBlockDetected', 'false'], filter: 'example.com##+js(ubo-set-constant, adBlockDetected, false)', hosts: [host] },
      { rulesetId: 'trackers-ubo-privacy', name: 'ubo-no-setTimeout-if', args: ['ga'], filter: '##+js(ubo-no-setTimeout-if, ga)', hosts: [host] },
    ],
  };
}
