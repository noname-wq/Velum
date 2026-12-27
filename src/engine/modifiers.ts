/**
 * `$replace`, `$redirect-rule` and `$cname` filters, background side (Firefox
 * only): see `modifiers-core.ts` for what they do. `webrequest.ts` asks the index
 * for every request; `$replace` filters then edit the response.
 *
 * `$replace` changes what a page's own code does, like a scriptlet, and follows
 * the scope of scriptlets (`pageScopes`). The other two only shape decisions of
 * the network rules.
 */
import { browser } from 'wxt/browser';
import { COMPILED } from '../lists/compiled';
import { kv } from '../platform/ext';
import { getSettings, getSites } from '../storage/settings';
import { inScope } from './host-patterns';
import { isTextResponse, modifierFile, ModifierIndex, replaceIn, type ModifierData, type ReplaceFilter, type Sourced } from './modifiers-core';
import { noteEdit, type BodyChange } from './response-body';
import { ENGINE_KEY, type EngineStatus } from './rulesets';
import { pageScopes } from './scopes';
import { activeUserView } from './user-filters-data';
import { useModifiers, type ResponseDetails } from './webrequest';
import type { HttpHeader, NetRequest } from './webrequest-core';

const files = new Map<string, Promise<ModifierData | null>>();
const loadFile = (rulesetId: string) => {
  let p = files.get(rulesetId);
  if (!p) {
    p = fetch(browser.runtime.getURL(modifierFile(rulesetId) as '/'))
      .then((r) => r.json() as Promise<ModifierData>)
      .catch(() => null);
    files.set(rulesetId, p);
  }
  return p;
};

async function buildIndex(enabled: readonly string[]): Promise<ModifierIndex> {
  const lists = COMPILED.lists.filter((l) => l.modifiers && enabled.includes(l.rulesetId)).map((l) => l.rulesetId);
  const [bundled, user] = await Promise.all([Promise.all(lists.map(loadFile)), activeUserView()]);
  return new ModifierIndex([
    ...bundled.flatMap((data, i) => (data ? [{ rulesetId: lists[i]!, ...data }] : [])),
    ...user.sources.flatMap(({ rulesetId, data }) => (data.modifiers ? [{ rulesetId, ...data.modifiers }] : [])),
  ]);
}

/** Takes the enabled lists and the user's filters; called when either changes. */
export async function syncModifiers(enabled: readonly string[]): Promise<void> {
  // Requests keep using the previous filters until the new ones are read.
  useModifiers(await buildIndex(enabled), changeOf);
}

/** The edit that `filters` make to a response, or null when it is no text or the site is out of scope. */
async function changeOf(d: ResponseDetails, req: NetRequest, filters: Sourced<ReplaceFilter>[], headers: HttpHeader[]): Promise<BodyChange | null> {
  const header = (name: string) => headers.find((h) => h.name.toLowerCase() === name)?.value ?? '';
  const contentType = header('content-type');
  const { type, method } = req;
  if (!isTextResponse({ type, method, statusCode: d.statusCode, contentType, disposition: header('content-disposition') })) return null;
  const isDocument = type === 'main_frame' || type === 'sub_frame';
  const host = isDocument ? req.host : (req.initiatorHost ?? req.host);
  const [sites, settings] = await Promise.all([getSites(), getSettings()]);
  if (!inScope(host, (await pageScopes(sites, settings)).scriptlets)) return null;
  return (body) => {
    const replaced = replaceIn(body, filters, contentType);
    for (const f of (replaced?.by ?? []) as Sourced<ReplaceFilter>[])
      noteEdit(d.tabId, host, { kind: 'replace', rulesetId: f.rulesetId, selector: `$replace=${f.value}`, filter: f.source, count: 1 });
    return replaced?.body ?? null;
  };
}

/** Call once from the background, right after `startWebRequestEngine`: at browser start requests come before the first sync. */
export const startModifiers = (): void =>
  useModifiers(
    kv.get<EngineStatus | null>(ENGINE_KEY, null).then((engine) => buildIndex(engine?.enabled ?? [])),
    changeOf,
  );
