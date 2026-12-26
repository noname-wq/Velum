/**
 * “Fix this site”: finds what breaks a page by bisection.
 *
 * Suspects are the parts of Velum active on the page: each request host it
 * blocked or replaced (from the request log), element hiding, scriptlets and
 * the automatic “reject all” on cookie banners.
 * The flow first reloads the page with all of Velum switched off. If the page
 * still breaks, Velum is not the cause. Otherwise it switches off half of the
 * remaining suspects per reload and asks whether the page works, until one
 * suspect is left and confirmed. The user can then keep that suspect off on
 * the site as a scoped exception.
 *
 * This module is pure; `fix.ts` applies each test to the browser.
 */
import type { LogEntry, RuleRef, TabLog } from './request-log-core';
import { levelOfRule } from './levels-core';

/** Pseudo ruleset ids for blocks by the Strict and Lockdown levels. */
export const LEVEL_SOURCES: Record<string, string> = { 'level-strict': 'Strict level', 'level-lockdown': 'Lockdown level' };

function sourceOf(rule: RuleRef): string | null {
  if (!rule.rulesetId.startsWith('_')) return rule.rulesetId;
  const level = rule.rulesetId === '_dynamic' ? levelOfRule(rule.ruleId) : null;
  return level ? `level-${level}` : null;
}

/** Whether a request suspect was blocked only by protection levels (kept as a level exception). */
export const isLevelOnly = (s: { rulesets: string[] }) => s.rulesets.length > 0 && s.rulesets.every((r) => r in LEVEL_SOURCES);

export type Suspect =
  | {
      kind: 'requests';
      /** Request host blocked or replaced on the page. */
      host: string;
      /** Requests to the host that were blocked or replaced. */
      count: number;
      /** Rulesets whose rules blocked them (`level-*` for protection levels). */
      rulesets: string[];
      /**
       * The list rules that blocked them (at most `MAX_SUSPECT_RULES`), kept for a
       * report to the list's maintainers: once the host is allowed for a test,
       * the request log no longer shows them.
       */
      rules?: RuleRef[];
    }
  | { kind: 'cosmetics' }
  | { kind: 'scriptlets' }
  /** Automatic “reject all” on cookie banners. */
  | { kind: 'autoReject' };

export type FixPhase =
  /** Everything off: does the page work at all? */
  | 'baseline'
  /** Half of the remaining suspects off. */
  | 'bisect'
  /** Only the last suspect off. */
  | 'confirm'
  /** The cause is `suspects[culprit]`. */
  | 'found'
  /** The page breaks with Velum off too. */
  | 'not-velum'
  /** Velum is involved but no single suspect explains it. */
  | 'unclear';

export interface FixState {
  tabId: number;
  /** Site being fixed (the tab's hostname when the flow started). */
  host: string;
  startedAt: number;
  suspects: Suspect[];
  phase: FixPhase;
  /** Indexes into `suspects` that may still be the cause. */
  candidates: number[];
  /** Indexes switched off in the current test (all of Velum in `baseline`). */
  testing: number[];
  /** Tests answered so far. */
  step: number;
  culprit?: number;
}

/** What a test switches off. */
export interface TestPlan {
  /** All of Velum (baseline). */
  all: boolean;
  /** Request hosts allowed for the test. */
  hosts: string[];
  cosmetics: boolean;
  scriptlets: boolean;
  autoReject: boolean;
}

export const fixKey = (tabId: number) => `fix:${tabId}`;
/** `storage.session`: ids of the tabs with a running flow, so that navigations need not read the whole storage. */
export const FIX_TABS_KEY = 'fixTabs';

/** List rules kept per request suspect. */
export const MAX_SUSPECT_RULES = 8;

const counted = (e: LogEntry) => e.outcome === 'blocked' || e.outcome === 'redirected';

/** Suspects for a page from its request log: busiest hosts first, then element hiding, scriptlets and auto-reject. */
export function collectSuspects(log: TabLog | null): Suspect[] {
  const byHost = new Map<string, { count: number; rulesets: Set<string>; rules: Map<string, RuleRef> }>();
  for (const e of log?.entries ?? []) {
    if (!counted(e)) continue;
    let host: string;
    try {
      host = new URL(e.url).hostname;
    } catch {
      continue;
    }
    const s = byHost.get(host) ?? { count: 0, rulesets: new Set<string>(), rules: new Map<string, RuleRef>() };
    s.count++;
    const source = e.rule ? sourceOf(e.rule) : null;
    if (source) s.rulesets.add(source);
    // Rules of lists (static rulesets, filter updates, the user's sources); not Velum's own dynamic rules.
    if (e.rule && !e.rule.rulesetId.startsWith('_') && s.rules.size < MAX_SUSPECT_RULES) {
      const r = e.rule;
      const key = `${r.rulesetId}:${r.ruleId}:${r.update ? 'u' : ''}${r.user ? 'm' : ''}${r.popup !== undefined ? 'p' : ''}`;
      if (!s.rules.has(key)) s.rules.set(key, r);
    }
    byHost.set(host, s);
  }
  const requests: Suspect[] = [...byHost]
    .sort(([a, x], [b, y]) => y.count - x.count || a.localeCompare(b))
    .map(([host, s]) => ({
      kind: 'requests',
      host,
      count: s.count,
      rulesets: [...s.rulesets].sort(),
      ...(s.rules.size ? { rules: [...s.rules.values()] } : {}),
    }));
  return [...requests, { kind: 'cosmetics' }, { kind: 'scriptlets' }, { kind: 'autoReject' }];
}

export function startFix(tabId: number, host: string, suspects: Suspect[], now = Date.now()): FixState {
  const all = suspects.map((_, i) => i);
  return { tabId, host, startedAt: now, suspects, phase: 'baseline', candidates: all, testing: all, step: 0 };
}

/** Plans the next test from the remaining candidates. */
function next(state: FixState, confirmed: boolean): FixState {
  const { candidates } = state;
  if (candidates.length === 0) return { ...state, phase: 'unclear', testing: [] };
  if (candidates.length === 1) {
    // Already proven when the last test switched off exactly this suspect and the page worked.
    if (confirmed) return { ...state, phase: 'found', culprit: candidates[0], testing: [] };
    return { ...state, phase: 'confirm', testing: [...candidates] };
  }
  return { ...state, phase: 'bisect', testing: candidates.slice(0, Math.ceil(candidates.length / 2)) };
}

/** Applies the user's answer to the current test. */
export function answer(state: FixState, works: boolean): FixState {
  const answered = { ...state, step: state.step + 1 };
  switch (state.phase) {
    case 'baseline':
      return works ? next(answered, false) : { ...answered, phase: 'not-velum', testing: [] };
    case 'bisect': {
      const off = new Set(state.testing);
      const candidates = works ? state.testing : state.candidates.filter((i) => !off.has(i));
      return next({ ...answered, candidates }, works && candidates.length === 1);
    }
    case 'confirm':
      return works
        ? { ...answered, phase: 'found', culprit: state.testing[0], testing: [] }
        : { ...answered, phase: 'unclear', testing: [] };
    default:
      return state;
  }
}

/** Whether the flow is waiting for the user to test the page. */
export const isTesting = (s: FixState) => s.phase === 'baseline' || s.phase === 'bisect' || s.phase === 'confirm';

/** What the current test switches off. */
export function testPlan(state: FixState): TestPlan {
  if (state.phase === 'baseline') return { all: true, hosts: [], cosmetics: true, scriptlets: true, autoReject: true };
  // Once found, the culprit stays off so the page keeps working while the user decides.
  const indexes = state.phase === 'found' && state.culprit !== undefined ? [state.culprit] : isTesting(state) ? state.testing : [];
  const off = indexes.map((i) => state.suspects[i]!);
  return {
    all: false,
    hosts: off.flatMap((s) => (s.kind === 'requests' ? [s.host] : [])),
    cosmetics: off.some((s) => s.kind === 'cosmetics'),
    scriptlets: off.some((s) => s.kind === 'scriptlets'),
    autoReject: off.some((s) => s.kind === 'autoReject'),
  };
}

/** Rough number of tests still to come, for a progress hint. */
export function testsLeft(state: FixState): number {
  if (!isTesting(state)) return 0;
  const n = state.phase === 'baseline' ? state.suspects.length : state.candidates.length;
  const bisect = n > 1 ? Math.ceil(Math.log2(n)) : 0;
  return (state.phase === 'baseline' ? 1 : 0) + bisect + 1;
}
