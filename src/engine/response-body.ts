/**
 * Editing response bodies (Firefox only, `filterResponseData`), and the record
 * of what was edited for “On this page” in the request log: the page itself no
 * longer shows it. Records are kept per tab in `html:<tabId>` (`storage.session`)
 * until the tab opens another page.
 */
import { browser } from 'wxt/browser';
import { joinBytes } from './html-filter-core';
import { addHidingHit, htmlHitsKey, type HidingHit } from './page-activity-core';

/** Gets a complete body and returns the edited one, or null when nothing changes. */
export type BodyChange = (body: Uint8Array) => Uint8Array | null;

/** Larger responses pass unedited. */
const MAX_BODY = 8 * 1024 * 1024;
/** A response still being sent after this long passes unedited: some never end. */
const MAX_WAIT_MS = 15_000;

interface StreamFilter {
  ondata: ((e: { data: ArrayBuffer }) => void) | null;
  onstop: (() => void) | null;
  onerror: (() => void) | null;
  write(data: Uint8Array): void;
  close(): void;
  disconnect(): void;
}

/** Holds a response until it is complete and passes it on through `changes`, one after the other. */
export function rewriteBody(requestId: string, changes: readonly BodyChange[]): void {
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
    if (size > MAX_BODY) {
      if (timer !== null) clearTimeout(timer);
      passOn();
    } else timer ??= setTimeout(passOn, MAX_WAIT_MS);
  };
  filter.onstop = () => {
    if (timer !== null) clearTimeout(timer);
    let body = joinBytes(held);
    for (const change of changes) {
      try {
        body = change(body) ?? body;
      } catch (err) {
        console.error('[velum] response filters', err);
      }
    }
    filter.write(body);
    filter.close();
  };
  filter.onerror = () => {
    if (timer !== null) clearTimeout(timer);
  };
}

// ── For the request log ─────────────────────────────────────────────────────

/** Tab → what was edited in its page. The Firefox background page lives as long as the browser. */
const hits = new Map<number, Map<string, HidingHit>>();
let writes: Promise<unknown> = Promise.resolve();
const store = (job: () => Promise<unknown>) => {
  writes = writes.then(job).catch(() => {});
};

export function noteEdit(tabId: number, host: string, hit: Omit<HidingHit, 'hosts'>): void {
  if (tabId < 0) return;
  const page = hits.get(tabId) ?? new Map<string, HidingHit>();
  hits.set(tabId, page);
  addHidingHit(page, hit, host);
  store(() => browser.storage.session.set({ [htmlHitsKey(tabId)]: [...page.values()] }));
}

export function forgetEdits(tabId: number): void {
  if (hits.delete(tabId)) store(() => browser.storage.session.remove(htmlHitsKey(tabId)));
}
