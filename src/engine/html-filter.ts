/**
 * HTML filters, background side (Firefox only): see `html-filter-core.ts` for
 * what they do to a page.
 *
 * Every document response passes `onDocument` (called by `webrequest.ts`). Only
 * sites with filters of the enabled lists or of the user go further; their
 * response is held until it is complete, filtered and passed on. Filters follow
 * the scope of element hiding (`pageScopes`). What was removed is kept per tab in
 * `html:<tabId>` (`storage.session`) for “On this page” in the request log, since
 * the page itself no longer shows it.
 */
import { browser } from 'wxt/browser';
import { COMPILED } from '../lists/compiled';
import { kv } from '../platform/ext';
import { getSettings, getSites } from '../storage/settings';
import { cutElements, headerOf, joinBytes, type HtmlFilterData } from './html-filter-core';
import { hostCandidates, inScope } from './host-patterns';
import { addHidingHit, htmlHitsKey, type HidingHit } from './page-activity-core';
import { ENGINE_KEY, type EngineStatus } from './rulesets';
import { pageScopes, webHostname } from './scopes';
import { liftedOn, type UserView } from './user-filters-core';
import { activeUserView } from './user-filters-data';
import { useDocumentStage } from './webrequest';
import type { HttpHeader } from './webrequest-core';

/** Larger pages pass unfiltered. */
const MAX_PAGE = 8 * 1024 * 1024;
/** A page still being sent after this long passes unfiltered: some never end. */
const MAX_WAIT_MS = 15_000;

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

interface DocumentResponse {
  requestId: string;
  tabId: number;
  type: string;
  url: string;
  statusCode?: number;
}

interface StreamFilter {
  ondata: ((e: { data: ArrayBuffer }) => void) | null;
  onstop: (() => void) | null;
  onerror: (() => void) | null;
  write(data: Uint8Array): void;
  close(): void;
  disconnect(): void;
}

const headerValue = (headers: readonly HttpHeader[], name: string) =>
  headers.find((h) => h.name.toLowerCase() === name)?.value ?? '';

/** Passes a response through `change`, which sees all of it at once. */
function rewrite(requestId: string, change: (page: Uint8Array) => Uint8Array | null): void {
  const filter = (browser.webRequest as unknown as { filterResponseData(id: string): StreamFilter }).filterResponseData(requestId);
  let held: Uint8Array[] = [];
  let size = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const passOn = () => {
    filter.ondata = null;
    filter.onstop = null;
    for (const part of held) filter.write(part);
    held = [];
    filter.disconnect();
  };
  filter.ondata = ({ data }) => {
    held.push(new Uint8Array(data));
    size += data.byteLength;
    if (size > MAX_PAGE) {
      if (timer !== null) clearTimeout(timer);
      passOn();
    } else timer ??= setTimeout(passOn, MAX_WAIT_MS);
  };
  filter.onstop = () => {
    if (timer !== null) clearTimeout(timer);
    const page = joinBytes(held);
    let changed: Uint8Array | null = null;
    try {
      changed = change(page);
    } catch (err) {
      console.error('[velum] HTML filters', err);
    }
    filter.write(changed ?? page);
    filter.close();
  };
  filter.onerror = () => {
    if (timer !== null) clearTimeout(timer);
  };
}

/**
 * Applies the HTML filters of a document's site. Returns the response headers
 * when a filter removed some, else null.
 */
async function onDocument(d: DocumentResponse, headers: HttpHeader[]): Promise<HttpHeader[] | null> {
  if (d.type === 'main_frame') clearHits(d.tabId);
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
  if (elements.length && isPage && !isDownload) {
    rewrite(d.requestId, (page) => {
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
    });
  }
  return kept;
}

// ── For the request log ─────────────────────────────────────────────────────

/** Tab → what was removed from its page. The Firefox background page lives as long as the browser. */
const hits = new Map<number, Map<string, HidingHit>>();
let writes: Promise<unknown> = Promise.resolve();
const store = (job: () => Promise<unknown>) => {
  writes = writes.then(job).catch(() => {});
};

function note(tabId: number, host: string, f: SourcedFilter, count: number): void {
  const page = hits.get(tabId) ?? new Map<string, HidingHit>();
  hits.set(tabId, page);
  const filter = `${f.host}##^${f.selector}`;
  addHidingHit(page, { kind: 'html', rulesetId: f.rulesetId, selector: f.selector, filter, count }, host);
  store(() => browser.storage.session.set({ [htmlHitsKey(tabId)]: [...page.values()] }));
}

function clearHits(tabId: number): void {
  if (hits.delete(tabId)) store(() => browser.storage.session.remove(htmlHitsKey(tabId)));
}

/** Call once from the background, right after `startWebRequestEngine`. */
export function startHtmlFilters(): void {
  useDocumentStage(onDocument);
  browser.tabs.onRemoved.addListener(clearHits);
}
