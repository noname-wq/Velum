/**
 * Page activity: what Velum changes on a page besides requests, for the
 * request log. The pure parts: reading the call tables of generated scriptlet
 * files, resolving them for a host the way the generated script does, and
 * merging per-frame results.
 *
 * Hiding and scriptlets are computed when the dashboard asks for them and shown
 * there only, never stored. Cookie banners are the exception: they are recorded
 * for the session as they are answered (`consent-log-core.ts`).
 */
import type { PageConsent } from './consent-log-core';
import type { ScriptletCall } from './scriptlet-calls';

/**
 * `html`: taken out of the page before the browser read it; `replace`: text of a response changed
 * (both Firefox only, `response-body.ts`).
 */
export type HidingKind = 'specific' | 'generic' | 'procedural' | 'html' | 'replace' | 'user';

/** `storage.session`: what HTML and `$replace` filters changed in the page of a tab (`HidingHit[]`). */
export const htmlHitsKey = (tabId: number) => `html:${tabId}`;

/** A hiding rule that matches elements on the page now. */
export interface HidingHit {
  kind: HidingKind;
  /** List the rule comes from; absent for the user's own rules. */
  rulesetId?: string;
  selector: string;
  /** The rule as written in a filter list (`host##selector`, `##selector`). */
  filter: string;
  /** Elements matched across frames. */
  count: number;
  /** Hosts of the frames where it matches. */
  hosts: string[];
}

/** A scriptlet call Velum runs on the page. */
export interface ScriptletHit {
  rulesetId: string;
  name: string;
  args: string[];
  /** The rule as written in a filter list (`host##+js(…)`). */
  filter: string;
  /** Hosts of the frames where it runs. */
  hosts: string[];
}

export interface FrameActivity {
  frameId: number;
  host: string;
  /** Element hiding runs in the frame. */
  cosmetics: boolean;
  /** Scriptlets run in the frame. */
  scriptlets: boolean;
}

export interface PageActivity {
  pageUrl: string;
  /** When it was computed (ms epoch). */
  at: number;
  frames: FrameActivity[];
  /** Frames left out to keep the scan short. */
  framesSkipped: number;
  hiding: HidingHit[];
  scriptlets: ScriptletHit[];
  /** Cookie banners and what auto-reject did with them. */
  consent: PageConsent;
  /** Hiding rules checked against the page. */
  checked: number;
}

/** What the probe (`entrypoints/activity.ts`) offers in a frame. */
export interface ActivityProbe {
  /** Classes (`.name`) and ids (`#name`) used in the frame. */
  keys(): string[];
  /** Matches per selector; -1 for a selector the browser cannot parse. */
  count(css: string[], procedural: string[]): { css: number[]; procedural: number[] };
}

/** Most frames scanned per page, the top frame first. */
export const MAX_FRAMES = 30;

// ── Scriptlet tables ────────────────────────────────────────────────────────

export type { ScriptletCall };

/**
 * Ends a host that stands for the frames inside a site rather than the site
 * itself, as in uBlock Origin's `example.com>>##+js(…)`: every frame of a page of
 * that site, however deep and whatever its own address, but not the page.
 */
export const FRAMES_SUFFIX = '>>';

/** The data a generated scriptlet file carries (see `renderScript` in the compiler). */
export interface ScriptletTable {
  calls: ScriptletCall[];
  /** host or `entity.*` (in a list's table for frames: with `FRAMES_SUFFIX`) → call indexes. */
  hosts: Record<string, number[]>;
  /** Call indexes run on every site. */
  generic: number[];
  /** host or `entity.*` → excepted call indexes; -1 lifts every call. */
  except: Record<string, number[]>;
}

const TABLE_LINE = /^var (CALLS|HOSTS|GENERIC|EXCEPT) = (.*);$/gm;

/**
 * Reads the call table of a generated scriptlet file. Only the four JSON
 * lines are parsed; the code itself is never evaluated.
 */
export function parseScriptletTable(code: string): ScriptletTable | null {
  const parts: Record<string, unknown> = {};
  for (const m of code.matchAll(TABLE_LINE)) {
    if (m[1]! in parts) break; // only the header lines
    try {
      parts[m[1]!] = JSON.parse(m[2]!);
    } catch {
      return null;
    }
  }
  const { CALLS, HOSTS, GENERIC, EXCEPT } = parts;
  if (!Array.isArray(CALLS) || !Array.isArray(GENERIC) || !isRecord(HOSTS) || !isRecord(EXCEPT)) return null;
  return {
    calls: CALLS as ScriptletCall[],
    hosts: HOSTS as Record<string, number[]>,
    generic: GENERIC as number[],
    except: EXCEPT as Record<string, number[]>,
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Host keys the generated script looks up for a hostname: the host and each
 * parent domain, then `entity.*` forms with one or two labels stripped.
 */
export function scriptletHostKeys(hostname: string): string[] {
  const labels = hostname.toLowerCase().replace(/\.$/, '').split('.');
  const out: string[] = [];
  for (let i = 0; i < labels.length; i++) out.push(labels.slice(i).join('.'));
  for (let i = 0; i < labels.length; i++) {
    for (const k of [1, 2]) if (labels.length - i - k >= 1) out.push(`${labels.slice(i, labels.length - k).join('.')}.*`);
  }
  return out;
}

/**
 * Host keys for a frame of `hostname` inside a page of `site` (null for the page
 * itself): its own, then those for the frames inside the site. As in uBlock
 * Origin, only the page in the address bar counts, not the frames in between.
 */
export const frameHostKeys = (hostname: string, site: string | null): string[] => [
  ...scriptletHostKeys(hostname),
  ...(site ? scriptletHostKeys(site).map((key) => key + FRAMES_SUFFIX) : []),
];

/**
 * The calls a generated file runs on `hostname`, each with the host key it is
 * filed under (null for generic calls), in the order the script runs them.
 * Mirrors the generated script. `site`: the page a frame is in, for a list's
 * table for frames.
 */
export function scriptletCallsFor(
  table: ScriptletTable,
  hostname: string,
  site: string | null = null,
): { call: ScriptletCall; host: string | null }[] {
  if (!hostname) return [];
  const run: { index: number; host: string | null }[] = table.generic.map((index) => ({ index, host: null }));
  const skip = new Set<number>();
  for (const key of frameHostKeys(hostname, site)) {
    if (Object.hasOwn(table.hosts, key)) for (const index of table.hosts[key]!) run.push({ index, host: key });
    if (Object.hasOwn(table.except, key)) {
      for (const index of table.except[key]!) {
        if (index < 0) return [];
        skip.add(index);
      }
    }
  }
  const done = new Set<number>();
  const out: { call: ScriptletCall; host: string | null }[] = [];
  for (const { index, host } of run) {
    if (skip.has(index) || done.has(index)) continue;
    done.add(index);
    const call = table.calls[index];
    if (call) out.push({ call, host });
  }
  return out;
}

/** A scriptlet call written as a uBlock Origin-style filter. */
export function scriptletFilter(call: ScriptletCall, host: string | null): string {
  return `${host ?? ''}##+js(${call.join(', ')})`;
}

/** A hiding selector written as a filter. */
export const hidingFilter = (selector: string, host: string | null) => `${host ?? ''}##${selector}`;

// ── Merging ─────────────────────────────────────────────────────────────────

const KIND_ORDER: Record<HidingKind, number> = { user: 0, html: 1, replace: 2, specific: 3, procedural: 4, generic: 5 };

/** Adds a frame's hit, merging it with the same rule from other frames. */
export function addHidingHit(hits: Map<string, HidingHit>, hit: Omit<HidingHit, 'hosts'>, host: string): void {
  const key = `${hit.kind}\n${hit.rulesetId ?? ''}\n${hit.filter}`;
  const held = hits.get(key);
  if (!held) hits.set(key, { ...hit, hosts: [host] });
  else {
    held.count += hit.count;
    if (!held.hosts.includes(host)) held.hosts.push(host);
  }
}

export function addScriptletHit(hits: Map<string, ScriptletHit>, hit: Omit<ScriptletHit, 'hosts'>, host: string): void {
  const key = `${hit.rulesetId}\n${hit.filter}`;
  const held = hits.get(key);
  if (!held) hits.set(key, { ...hit, hosts: [host] });
  else if (!held.hosts.includes(host)) held.hosts.push(host);
}

/** The user's rules first, then removed elements, site-specific, procedural and generic ones; most matches first within each. */
export function sortHiding(hits: Iterable<HidingHit>): HidingHit[] {
  return [...hits].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || b.count - a.count || a.selector.localeCompare(b.selector));
}
