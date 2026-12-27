/**
 * HTML filters, background side (Firefox only): see `html-filter-core.ts` for
 * what they do to a page.
 *
 * Every document response passes `onDocument` (called by `webrequest.ts`). Only
 * sites with filters of the enabled lists or of the user go further; their
 * response is held until it is complete, filtered and passed on
 * (`response-body.ts`, which also records what was removed for the request log).
 * Filters follow the scope of element hiding (`pageScopes`).
 */
import { browser } from 'wxt/browser';
import { COMPILED } from '../lists/compiled';
import { kv } from '../platform/ext';
import { getSettings, getSites } from '../storage/settings';
import { cutElements, headerOf, type HtmlFilterData } from './html-filter-core';
import { hostCandidates, inScope } from './host-patterns';
import { forgetEdits, noteEdit, type BodyChange } from './response-body';
import { ENGINE_KEY, type EngineStatus } from './rulesets';
import { pageScopes, webHostname } from './scopes';
import { liftedOn, type UserView } from './user-filters-core';
import { activeUserView } from './user-filters-data';
import { useDocumentStage, type DocumentEdit, type ResponseDetails } from './webrequest';
import type { HttpHeader } from './webrequest-core';

interface SourcedFilter {
  rulesetId: string;
  host: string;
  selector: string;
}

interface Index {
  filters: Map<string, SourcedFilter[]>;
  except: Map<string, Set<string>>;
  user: UserView;
}

const files = new Map<string, Promise<HtmlFilterData>>();
const loadFile = (rulesetId: string) => {
  let p = files.get(rulesetId);
  if (!p) {
    p = fetch(browser.runtime.getURL(`/html/${rulesetId}.json` as '/'))
      .then((r) => r.json() as Promise<HtmlFilterData>)
      .catch(() => ({ filters: {}, except: {} }));
    files.set(rulesetId, p);
  }
  return p;
};

async function buildIndex(enabled: string[]): Promise<Index> {
  const user = await activeUserView();
  const lists = COMPILED.lists.filter((l) => l.htmlFilters && enabled.includes(l.rulesetId)).map((l) => l.rulesetId);
  const sources: ({ rulesetId: string } & HtmlFilterData)[] = [
    ...(await Promise.all(lists.map(async (rulesetId) => ({ rulesetId, ...(await loadFile(rulesetId)) })))),
    // Exceptions of the user are in `user.lifted`, for every list.
    ...user.sources.map(({ rulesetId, data }) => ({ rulesetId, filters: data.html ?? {}, except: {} })),
  ];
  const index: Index = { filters: new Map(), except: new Map(), user };
  for (const { rulesetId, filters, except } of sources) {
    for (const [host, selectors] of Object.entries(filters))
      index.filters.set(host, [...(index.filters.get(host) ?? []), ...selectors.map((selector) => ({ rulesetId, host, selector }))]);
    for (const [host, selectors] of Object.entries(except))
      index.except.set(host, new Set([...(index.except.get(host) ?? []), ...selectors]));
  }
  return index;
}

let index: Promise<Index> | null = null;

/** Takes the enabled lists and the user's filters; called when either changes. */
export async function syncHtmlFilters(enabled: string[]): Promise<void> {
  const next = buildIndex(enabled);
  // Pages keep using the previous filters until the new ones are read.
  await next;
  index = next;
}

/** At browser start pages may come before the first sync. */
const currentIndex = () =>
  (index ??= kv.get<EngineStatus | null>(ENGINE_KEY, null).then((engine) => buildIndex(engine?.enabled ?? [])));

function filtersFor({ filters, except, user }: Index, hostname: string): SourcedFilter[] {
  const keys = hostCandidates(hostname);
  const found = keys.flatMap((k) => filters.get(k) ?? []);
  if (!found.length) return [];
  const lifted = liftedOn(user, hostname);
  const off = (selector: string) => lifted.has(`^${selector}`) || ['', ...keys].some((k) => except.get(k)?.has(selector));
  const seen = new Set<string>();
  return found.filter(({ selector }) => !off(selector) && !seen.has(selector) && !!seen.add(selector));
}

// ── Responses ───────────────────────────────────────────────────────────────

const headerValue = (headers: readonly HttpHeader[], name: string) =>
  headers.find((h) => h.name.toLowerCase() === name)?.value ?? '';

/**
 * The HTML filters of a document's site: the response headers when a filter
 * removes some, and the change to the page.
 */
async function onDocument(d: ResponseDetails, headers: HttpHeader[]): Promise<DocumentEdit | null> {
  if (d.type === 'main_frame') forgetEdits(d.tabId);
  const host = webHostname(d.url);
  if (!host || d.tabId < 0) return null;
  const found = filtersFor(await currentIndex(), host);
  if (!found.length) return null;
  const [sites, settings] = await Promise.all([getSites(), getSettings()]);
  if (!inScope(host, (await pageScopes(sites, settings)).cosmetics)) return null;

  const dropped = found.filter((f) => headers.some((h) => h.name.toLowerCase() === headerOf(f.selector)));
  for (const f of dropped) note(d.tabId, host, f, 1);
  const names = new Set(dropped.map((f) => headerOf(f.selector)));
  const kept = dropped.length ? headers.filter((h) => !names.has(h.name.toLowerCase())) : null;

  const elements = found.filter((f) => headerOf(f.selector) === null);
  const contentType = headerValue(headers, 'content-type');
  const isPage = d.statusCode === 200 && /^\s*text\/html\b/i.test(contentType);
  const isDownload = /^\s*attachment\b/i.test(headerValue(headers, 'content-disposition'));
  let change: BodyChange | undefined;
  if (elements.length && isPage && !isDownload) {
    change = (page) => {
      const cut = cutElements(
        page,
        contentType,
        elements.map((f) => f.selector),
        (html) => new DOMParser().parseFromString(html, 'text/html'),
      );
      cut?.counts.forEach((n, i) => {
        if (n) note(d.tabId, host, elements[i]!, n);
      });
      return cut?.page ?? null;
    };
  }
  return { headers: kept, change };
}

function note(tabId: number, host: string, f: SourcedFilter, count: number): void {
  noteEdit(tabId, host, { kind: 'html', rulesetId: f.rulesetId, selector: f.selector, filter: `${f.host}##^${f.selector}`, count });
}

/** Call once from the background, right after `startWebRequestEngine`. */
export function startHtmlFilters(): void {
  useDocumentStage(onDocument);
  browser.tabs.onRemoved.addListener(forgetEdits);
}
