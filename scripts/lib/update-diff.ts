/**
 * Filter updates, build side: snapshots of compiled lists and the difference
 * between two of them (see `src/engine/updates-core.ts` for the format).
 *
 * A snapshot holds everything an update can change, read back from the
 * generated files in `public/`: DNR rules with their source filters, pop-up
 * filters, element-hiding selectors and the scriptlet call tables. A release publishes
 * the snapshot of its own build; the scheduled job compiles the current lists,
 * snapshots them and diffs the two.
 */
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { CompiledIndex, ScriptletRegistration } from '../../src/lists/compiled';
import { popupFile, type SourcedPopupRule } from '../../src/engine/popups-core';
import { ANY_KEY, genericKey, type LazyGeneric } from '../../src/engine/generic';
import { parseScriptletTable, type ScriptletCall, type ScriptletTable } from '../../src/engine/page-activity-core';
import {
  isPlainSelector,
  networkCost,
  UPDATE_CAPS,
  UPDATE_FORMAT,
  validatePopupRule,
  type AddedRule,
  type ListPatch,
  type NetRule,
  type NetworkPatch,
  type ScriptletPatch,
  type SelectorPatch,
  type UpdatePayload,
} from '../../src/engine/updates-core';
import { hostOnly, MAX_DOMAINS_PER_RULE, type DnrRule } from './optimize';

export const SNAPSHOT_FORMAT = 1;

export interface ListSnapshot {
  /** Bundled DNR rules, with their ids. */
  rules: DnrRule[];
  /** Source filter per rule (index = id - 1). */
  sources: string[];
  specific: Record<string, string[]>;
  procedural: Record<string, string[]>;
  /** Selectors of the static generic stylesheet. */
  genericStatic: string[];
  lazy: LazyGeneric;
  /** host, `entity.*` or either with `>>` (the frames inside the site) → call keys (`JSON.stringify(call)`); `''` for calls on every site. */
  scriptlets: Record<string, string[]>;
  /** Pop-up filters; absent in snapshots of releases whose updates cannot change them. */
  popups?: SourcedPopupRule[];
}

export interface Snapshot {
  format: typeof SNAPSHOT_FORMAT;
  buildId: string;
  builtAt: number;
  lists: Record<string, ListSnapshot>;
  /** Bundled `$redirect` resources. */
  redirects: string[];
  /** Scriptlet names the bundled runners implement. */
  scriptletNames: string[];
}

/** Selectors of a stylesheet written by `toHidingCss` (as `parseHidingCss` in `cosmetic.ts`). */
function parseHidingCss(css: string): string[] {
  return css
    .split('\n')
    .filter((line) => line && !line.startsWith('{'))
    .map((line) => (line.endsWith(',') ? line.slice(0, -1) : line));
}

const readJson = async <T>(file: string, fallback: T): Promise<T> =>
  existsSync(file) ? (JSON.parse(await readFile(file, 'utf8')) as T) : fallback;

/** Reads a snapshot of the compiled lists in `publicDir` described by `index`. */
export async function readSnapshot(publicDir: string, index: CompiledIndex & { buildId?: string }): Promise<Snapshot> {
  if (!index.buildId) throw new Error('The compiled index has no build id; run `npm run lists` first');
  const lists: Record<string, ListSnapshot> = {};
  for (const l of index.lists) {
    const id = l.rulesetId;
    const scriptlets = new Map<string, Set<string>>();
    const add = (host: string, key: string) => {
      let set = scriptlets.get(host);
      if (!set) scriptlets.set(host, (set = new Set()));
      set.add(key);
    };
    for (const reg of await readJson<ScriptletRegistration[]>(path.join(publicDir, `scriptlets/${id}.json`), [])) {
      const table = parseScriptletTable(await readFile(path.join(publicDir, reg.file), 'utf8'));
      if (!table) throw new Error(`Unreadable scriptlet table in ${reg.file}`);
      for (const [host, idx] of Object.entries(table.hosts)) for (const i of idx) add(host, JSON.stringify(table.calls[i]));
      for (const i of table.generic) add('', JSON.stringify(table.calls[i]));
    }
    const frames = await readJson<ScriptletTable | null>(path.join(publicDir, `scriptlets/${id}.frames.json`), null);
    for (const [site, idx] of Object.entries(frames?.hosts ?? {})) for (const i of idx) add(site, JSON.stringify(frames!.calls[i]));
    lists[id] = {
      rules: await readJson<DnrRule[]>(path.join(publicDir, `rulesets/${id}.json`), []),
      sources: await readJson<string[]>(path.join(publicDir, `sources/${id}.json`), []),
      specific: await readJson(path.join(publicDir, `cosmetic/${id}.json`), {}),
      procedural: await readJson(path.join(publicDir, `cosmetic/${id}.procedural.json`), {}),
      genericStatic: existsSync(path.join(publicDir, `cosmetic/${id}.css`))
        ? parseHidingCss(await readFile(path.join(publicDir, `cosmetic/${id}.css`), 'utf8'))
        : [],
      lazy: await readJson<LazyGeneric>(path.join(publicDir, `cosmetic/${id}.generic.json`), { keyed: {}, except: {} }),
      scriptlets: Object.fromEntries([...scriptlets].sort(([a], [b]) => a.localeCompare(b)).map(([h, s]) => [h, [...s].sort()])),
      popups: await readJson<SourcedPopupRule[]>(path.join(publicDir, popupFile(id)), []),
    };
  }
  const redirectsDir = path.join(publicDir, 'redirects');
  return {
    format: SNAPSHOT_FORMAT,
    buildId: index.buildId,
    builtAt: index.builtAt,
    lists,
    redirects: existsSync(redirectsDir) ? (await readdir(redirectsDir)).sort() : [],
    scriptletNames: Object.keys(await readJson<Record<string, string>>(path.join(publicDir, 'scriptlets/lib/index.json'), {})).sort(),
  };
}

// ── Network ─────────────────────────────────────────────────────────────────

/** JSON with sorted keys, so equal rules compare equal whatever the key order. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

interface DomainGroup {
  template: NetRule;
  domains: Set<string>;
  rules: { id: number; domains: string[] }[];
  source?: string;
}

interface PlainRule {
  id: number;
  rule: NetRule;
  source: string;
}

/**
 * Splits rules into domain groups (rules that differ only in
 * `requestDomains`; `||host^` counts as one domain, as in the optimiser) and
 * the rest, keyed by their canonical text.
 */
function classify(rules: DnrRule[], sources: string[]) {
  const groups = new Map<string, DomainGroup>();
  const plain = new Map<string, PlainRule[]>();
  for (const r of rules) {
    const { id, source: _, ...rest } = r;
    const source = sources[id - 1] ?? '';
    const { requestDomains, urlFilter, ...condition } = rest.condition;
    const host = !requestDomains && !condition.isUrlFilterCaseSensitive && typeof urlFilter === 'string' ? hostOnly(urlFilter) : undefined;
    const domains = requestDomains ?? (host ? [host] : null);
    if (!domains || (requestDomains && urlFilter !== undefined)) {
      const key = canonical(rest);
      plain.set(key, [...(plain.get(key) ?? []), { id, rule: rest as NetRule, source }]);
      continue;
    }
    const template: NetRule = { ...(rest.priority !== undefined ? { priority: rest.priority } : {}), action: rest.action, condition };
    const key = canonical(template);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { template, domains: new Set(), rules: [] }));
    for (const d of domains) g.domains.add(d);
    g.rules.push({ id, domains });
    g.source ??= templateSource(source, domains);
  }
  return { groups, plain };
}

/** The source of a domain rule with `{host}` in place of its domain. */
function templateSource(source: string, domains: string[]): string | undefined {
  if (!source) return undefined;
  if (source.includes('{host}')) return source;
  for (const d of domains) {
    const at = source.indexOf(`||${d}^`);
    if (at >= 0) return `${source.slice(0, at)}||{host}^${source.slice(at + d.length + 3)}`;
  }
  return undefined;
}

function domainRules(group: DomainGroup, domains: string[]): AddedRule[] {
  const sorted = [...domains].sort();
  const out: AddedRule[] = [];
  for (let i = 0; i < sorted.length; i += MAX_DOMAINS_PER_RULE) {
    const part = sorted.slice(i, i + MAX_DOMAINS_PER_RULE);
    const source = part.length === 1 && group.source ? group.source.replace('{host}', part[0]!) : group.source;
    out.push({
      rule: { ...group.template, condition: { ...group.template.condition, requestDomains: part } },
      ...(source ? { source } : {}),
    });
  }
  return out;
}

type RuleSnapshot = Pick<ListSnapshot, 'rules' | 'sources'>;

export interface DiffStats {
  /** Changes that wait for the next release (see `updates-core.ts`). */
  deferred: number;
}

/** Network changes of one list: bundled rules to switch off and rules to add. */
export function diffNetwork(base: RuleSnapshot, cur: RuleSnapshot, redirects: ReadonlySet<string>, stats: DiffStats): NetworkPatch {
  const b = classify(base.rules, base.sources);
  const c = classify(cur.rules, cur.sources);
  const disable = new Set<number>();
  const add: AddedRule[] = [];

  for (const [key, list] of b.plain) {
    const keep = c.plain.get(key)?.length ?? 0;
    for (const r of list.slice(keep)) disable.add(r.id);
  }
  for (const [key, list] of c.plain) {
    const have = b.plain.get(key)?.length ?? 0;
    for (const r of list.slice(have)) add.push({ rule: r.rule, ...(r.source ? { source: r.source } : {}) });
  }

  for (const key of new Set([...b.groups.keys(), ...c.groups.keys()])) {
    const bg = b.groups.get(key);
    const cg = c.groups.get(key);
    const group = cg ?? bg!;
    const removed = bg ? [...bg.domains].filter((d) => !cg?.domains.has(d)) : [];
    const added = cg ? [...cg.domains].filter((d) => !bg?.domains.has(d)) : [];
    if (removed.length && bg) {
      const gone = new Set(removed);
      for (const r of bg.rules) {
        if (!r.domains.some((d) => gone.has(d))) continue;
        disable.add(r.id);
        // The rest of a switched-off rule comes back as a dynamic rule.
        const keep = r.domains.filter((d) => !gone.has(d));
        if (keep.length) add.push(...domainRules({ ...group, source: group.source ?? bg.source }, keep));
      }
    }
    if (added.length) add.push(...domainRules(group, added));
  }

  // Redirects to resources this build does not have cannot be applied.
  const usable = add.filter((a) => {
    const target = (a.rule.action.redirect as { extensionPath?: string } | undefined)?.extensionPath;
    return !target || redirects.has(target.replace(/^\/redirects\//, ''));
  });
  stats.deferred += add.length - usable.length;
  return { disable: [...disable].sort((x, y) => x - y), add: usable };
}

// ── Pop-up filters ──────────────────────────────────────────────────────────

const canUpdatePopup = (rule: NetRule): boolean => {
  try {
    validatePopupRule(rule);
    return true;
  } catch {
    return false;
  }
};

/** Changes to a list's pop-up filters, compared like its network rules; what an update may not carry waits. */
export function diffPopups(base: readonly SourcedPopupRule[], cur: readonly SourcedPopupRule[], stats: DiffStats): NetworkPatch {
  const rulesOf = (popups: readonly SourcedPopupRule[]): RuleSnapshot => ({
    rules: popups.map(({ rule }, i) => ({ ...rule, id: i + 1 })),
    sources: popups.map((p) => p.source),
  });
  const { disable, add } = diffNetwork(rulesOf(base), rulesOf(cur), new Set(), stats);
  const usable = add.filter((a) => canUpdatePopup(a.rule));
  stats.deferred += add.length - usable.length;
  return { disable, add: usable };
}

// ── Element hiding ──────────────────────────────────────────────────────────

/** host or key → selectors added and removed. */
export function diffSelectors(
  base: Record<string, string[]>,
  cur: Record<string, string[]>,
  ok: (s: string) => boolean,
  stats: DiffStats,
): SelectorPatch {
  const out: SelectorPatch = {};
  for (const key of [...new Set([...Object.keys(base), ...Object.keys(cur)])].sort()) {
    const b = new Set(base[key] ?? []);
    const c = new Set(cur[key] ?? []);
    const added = [...c].filter((s) => !b.has(s));
    const add = added.filter(ok);
    stats.deferred += added.length - add.length;
    const remove = [...b].filter((s) => !c.has(s));
    if (add.length || remove.length) out[key] = { ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}) };
  }
  return out;
}

/**
 * Generic hiding: added selectors go to the lazy model (under their class or
 * id, or `ANY_KEY`); removals from the lazy model apply, removals from the
 * static stylesheet wait for the next release.
 */
export function diffGeneric(base: ListSnapshot, cur: ListSnapshot, stats: DiffStats): SelectorPatch {
  const keyOf = (lazy: LazyGeneric) => {
    const m = new Map<string, string>();
    for (const [k, sels] of Object.entries(lazy.keyed)) for (const s of sels) m.set(s, k);
    return m;
  };
  const bLazy = keyOf(base.lazy);
  const cLazy = keyOf(cur.lazy);
  const bAll = new Set([...base.genericStatic, ...bLazy.keys()]);
  const cAll = new Set([...cur.genericStatic, ...cLazy.keys()]);
  const out: SelectorPatch = {};
  const put = (key: string, op: 'add' | 'remove', s: string) => {
    const e = (out[key] ??= {});
    (e[op] ??= []).push(s);
  };
  for (const s of cAll) {
    if (bAll.has(s)) continue;
    if (!isPlainSelector(s)) stats.deferred++;
    else put(cLazy.get(s) ?? genericKey(s) ?? ANY_KEY, 'add', s);
  }
  for (const s of bAll) {
    if (cAll.has(s)) continue;
    const key = bLazy.get(s);
    if (key) put(key, 'remove', s);
    else stats.deferred++;
  }
  return out;
}

// ── Scriptlets ──────────────────────────────────────────────────────────────

const HOST_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

/** Calls added and removed per exact host; other changes wait for the next release. */
export function diffScriptlets(base: ListSnapshot, cur: ListSnapshot, names: ReadonlySet<string>, stats: DiffStats): ScriptletPatch {
  const out: ScriptletPatch = {};
  for (const host of [...new Set([...Object.keys(base.scriptlets), ...Object.keys(cur.scriptlets)])].sort()) {
    const b = new Set(base.scriptlets[host] ?? []);
    const c = new Set(cur.scriptlets[host] ?? []);
    const added = [...c].filter((k) => !b.has(k));
    const removed = [...b].filter((k) => !c.has(k));
    if (!added.length && !removed.length) continue;
    if (!HOST_RE.test(host)) {
      stats.deferred += added.length + removed.length;
      continue;
    }
    const parse = (k: string) => JSON.parse(k) as ScriptletCall;
    const add = added.map(parse).filter((call) => names.has(call[0]));
    stats.deferred += added.length - add.length;
    const remove = removed.map(parse);
    out[host] = { ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}) };
  }
  return out;
}

// ── Update ──────────────────────────────────────────────────────────────────

const nonEmpty = (o: object | undefined) => !!o && Object.keys(o).length > 0;

/**
 * The update that brings the build of `base` to the lists of `cur`. Lists
 * missing from `cur` (failed to compile) are left out. A list whose network
 * changes alone exceed the caps ships without them.
 */
export function diffSnapshots(base: Snapshot, cur: Snapshot, createdAt = Date.now()): { payload: UpdatePayload; stats: DiffStats } {
  const stats: DiffStats = { deferred: 0 };
  const redirects = new Set(base.redirects);
  const names = new Set(base.scriptletNames);
  const lists: Record<string, ListPatch> = {};
  for (const [id, b] of Object.entries(base.lists)) {
    const c = cur.lists[id];
    if (!c) continue;
    const patch: ListPatch = {};
    const network = diffNetwork(b, c, redirects, stats);
    const cost = networkCost(network);
    if ((Object.keys(cost) as (keyof typeof cost)[]).some((k) => cost[k] > UPDATE_CAPS[k])) {
      stats.deferred += network.add.length + network.disable.length;
    } else if (network.add.length || network.disable.length) {
      patch.network = network;
    }
    if (b.popups && c.popups) {
      const popups = diffPopups(b.popups, c.popups, stats);
      if (popups.add.length || popups.disable.length) patch.popups = popups;
    }
    const specific = diffSelectors(b.specific, c.specific, isPlainSelector, stats);
    const procedural = diffSelectors(b.procedural, c.procedural, (s) => s.length > 0 && s.length <= 4096, stats);
    const generic = diffGeneric(b, c, stats);
    const genericExcept = diffSelectors(b.lazy.except, c.lazy.except, isPlainSelector, stats);
    const scriptlets = diffScriptlets(b, c, names, stats);
    if (nonEmpty(specific)) patch.specific = specific;
    if (nonEmpty(procedural)) patch.procedural = procedural;
    if (nonEmpty(generic)) patch.generic = generic;
    if (nonEmpty(genericExcept)) patch.genericExcept = genericExcept;
    if (nonEmpty(scriptlets)) patch.scriptlets = scriptlets;
    if (nonEmpty(patch)) lists[id] = patch;
  }
  return { payload: { format: UPDATE_FORMAT, buildId: base.buildId, createdAt, lists }, stats };
}
