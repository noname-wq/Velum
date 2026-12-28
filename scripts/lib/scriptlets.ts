/**
 * Scriptlet filters (`##+js(...)`, `#%#//scriptlet(...)`) → per-site call
 * tables and self-contained MAIN-world scripts.
 *
 * Scriptlet implementations come from AdGuard Scriptlets (GPL-3.0), which also
 * understands uBlock Origin names through its `ubo-*` aliases, and from Velum's
 * own `scripts/scriptlets/` where the library has nothing that does the same.
 * `resolveCall` (`src/engine/scriptlet-calls.ts`) decides which one a filter
 * calls. Every implementation is a standalone `function (source, args)`, so it
 * can be embedded verbatim into a generated file: nothing is evaluated from
 * strings at runtime, and the page's CSP does not apply to registered content
 * scripts.
 *
 * Output layout (see `emitScriptletFiles`): one file per (list, implementation),
 * registered by the background only on the hosts that need it, so a page parses
 * just the scriptlets it actually uses. Calls for `entity.*` hosts and generic
 * calls go to a separate `.any.js` file that matches every site.
 *
 * Filters for the frames inside a site (`host>>`) have no file to register, as
 * such a frame may be on any host: they are emitted as a table of data, which
 * the background applies (see `src/engine/scriptlets.ts`).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { scriptlets, SCRIPTLETS_VERSION } from '@adguard/scriptlets';
import { splitAdgArgs, splitUboArgs } from '../../src/engine/scriptlet-args';
import { FRAMES_SUFFIX, type ScriptletTable } from '../../src/engine/page-activity-core';
import { RUN_FILE, RUN_KEY, RUNNER_GLOBAL } from '../../src/engine/scriptlet-runner';
import { isTrustedOnly, resolveCall, type ScriptletCall } from '../../src/engine/scriptlet-calls';

// Argument parsing is shared with the runtime parser of the user's own filters.
export { splitAdgArgs, splitUboArgs, type ScriptletCall };

/** Exception key that disables every scriptlet on a site (`#@#+js()`). */
export const ALL_SCRIPTLETS = '*';

export interface ScriptletSet {
  /** host or `entity.*` → call keys. */
  specific: Map<string, Set<string>>;
  /** `host>>` or `entity.*>>` → keys of calls for every frame inside that site. */
  frames: Map<string, Set<string>>;
  /** Calls applied on every site. */
  generic: Set<string>;
  /** host, `entity.*` or either with `>>` (or `''` for everywhere) → excepted call keys or `ALL_SCRIPTLETS`. */
  exceptions: Map<string, Set<string>>;
  skipped: { unsupported: number; untrusted: number; invalid: number };
}

export function emptyScriptletSet(): ScriptletSet {
  return {
    specific: new Map(),
    frames: new Map(),
    generic: new Set(),
    exceptions: new Map(),
    skipped: { unsupported: 0, untrusted: 0, invalid: 0 },
  };
}

const HOST_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const ENTITY_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.\*$/;

export const isEntity = (host: string) => ENTITY_RE.test(host);

/** `host>>`: the frames inside the site, whatever their own address. */
const isFrames = (host: string) => host.endsWith(FRAMES_SUFFIX);

// ── Name resolution ─────────────────────────────────────────────────────────

/** An implementation: the function's name and its source, embedded as it is. */
export interface ScriptletFn {
  name: string;
  source: string;
  /** Where it comes from, for the header of generated files. */
  origin: string;
}

/**
 * Velum's own scriptlets, by the names they answer to. They are read as text:
 * a bundler or a TypeScript loader could rewrite a function's `toString()`.
 */
const OWN: Record<string, string[]> = {
  velumReplaceNodeText: [
    'ubo-trusted-replace-node-text',
    'ubo-remove-node-text',
    // Names earlier versions stored in the user's compiled filters.
    'ubo-remove-node-text.js',
    'ubo-rmnt',
    'ubo-rmnt.js',
  ],
  velumReplaceXhrResponse: ['ubo-trusted-replace-xhr-response'],
  velumPreventClipboardWrite: ['ubo-trusted-prevent-clipboard-write'],
  velumEditObject: [
    'ubo-edit-inbound-object',
    'ubo-trusted-edit-inbound-object',
    'ubo-jsonl-edit-xhr-response',
    'ubo-trusted-jsonl-edit-xhr-response',
    // `json-edit` in the forms the library cannot read; the others go to its `ubo-json-edit`.
    'ubo-json-edit-object',
    'ubo-trusted-json-edit-object',
  ],
  velumPreventDomBypass: ['ubo-trusted-prevent-dom-bypass'],
  velumOverrideElementMethod: ['ubo-trusted-override-element-method'],
  velumCreateHtml: ['ubo-trusted-create-html'],
};

const ownNames = new Map(Object.entries(OWN).flatMap(([fn, names]) => names.map((name) => [name, fn] as const)));

/** Names Velum's own scriptlets answer to. */
export const OWN_SCRIPTLET_NAMES: readonly string[] = [...ownNames.keys()];

const loaded = new Map<string, ScriptletFn>();

/** The clipboard notice's texts, by language without its region, for a script that cannot ask the extension for them. */
function noticeMessages(): string {
  const dir = new URL('../../public/_locales/', import.meta.url);
  const out: Record<string, Record<string, string>> = {};
  for (const locale of readdirSync(dir).sort()) {
    const file = JSON.parse(readFileSync(new URL(`${locale}/messages.json`, dir), 'utf8')) as Record<string, { message: string }>;
    const text = (key: string) => file[`clipguard_${key}`]!.message;
    out[locale.split('_')[0]!] = { title: text('title'), text: text('text'), close: text('close') };
  }
  return JSON.stringify(out);
}

/** The function a file in `scripts/scriptlets/` defines, without the comment above it. */
function sourceOf(fn: string, dir = ''): string {
  const text = readFileSync(new URL(`../scriptlets/${dir}${fn}.js`, import.meta.url), 'utf8');
  const at = text.indexOf(`function ${fn}(`);
  if (at < 0) throw new Error(`scripts/scriptlets/${dir}${fn}.js does not define ${fn}`);
  return text.slice(at).trimEnd();
}

function ownScriptlet(fn: string): ScriptletFn {
  let own = loaded.get(fn);
  if (!own) {
    const source = sourceOf(fn)
      .replace('__MESSAGES__', () => noticeMessages())
      .replace('__PROXY_APPLY__', () => sourceOf('proxyApply', 'lib/'));
    own = { name: fn, source, origin: 'Velum, adapted from uBlock Origin (GPL-3.0)' };
    loaded.set(fn, own);
  }
  return own;
}

export function scriptletFunction(name: string): ScriptletFn | undefined {
  const own = ownNames.get(name);
  if (own) return ownScriptlet(own);
  const fn = scriptlets.getScriptletFunction(name) as unknown;
  if (typeof fn !== 'function') return undefined;
  return { name: fn.name, source: String(fn), origin: `AdGuard Scriptlets ${SCRIPTLETS_VERSION} (GPL-3.0)` };
}

const isBundled = (name: string) => scriptletFunction(name) !== undefined;

// ── Collection ──────────────────────────────────────────────────────────────

function add(map: Map<string, Set<string>>, host: string, key: string) {
  let set = map.get(host);
  if (!set) map.set(host, (set = new Set()));
  set.add(key);
}

/**
 * Records one scriptlet filter. `sep` is the cosmetic separator (`##`, `#@#`,
 * `#%#`, `#@%#`) and `body` the text after it. Returns `false` when the line is
 * not a scriptlet filter at all.
 */
export function collectScriptlet(
  set: ScriptletSet,
  domainsPart: string,
  sep: string,
  body: string,
  trusted: boolean,
): boolean {
  const exception = sep.includes('@');
  let call: ScriptletCall | null;

  if (sep === '##' || sep === '#@#') {
    const m = /^\+js\((.*)\)$/.exec(body);
    if (!m) return false;
    const inner = m[1]!.trim();
    if (!inner) {
      call = null;
    } else {
      const [rawName = '', ...args] = splitUboArgs(inner);
      call = resolveCall(rawName, args, 'ubo', isBundled);
      if (!call) {
        if (!exception) set.skipped.unsupported++;
        return true;
      }
    }
  } else if (sep === '#%#' || sep === '#@%#') {
    const m = /^\/\/scriptlet\((.*)\)$/.exec(body);
    if (!m) return false;
    const parts = splitAdgArgs(m[1]!);
    if (!parts) {
      set.skipped.invalid++;
      return true;
    }
    if (!parts.length) {
      call = null;
    } else {
      const [rawName = '', ...args] = parts;
      call = resolveCall(rawName, args, 'adg', isBundled);
      if (!call) {
        if (!exception) set.skipped.unsupported++;
        return true;
      }
    }
  } else {
    return false;
  }

  if (call && !exception && isTrustedOnly(call[0]) && !trusted) {
    set.skipped.untrusted++;
    return true;
  }
  if (!call && !exception) {
    set.skipped.invalid++;
    return true;
  }

  const key = call ? JSON.stringify(call) : ALL_SCRIPTLETS;
  const domains = domainsPart
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
  const valid = (d: string) => {
    const host = isFrames(d) ? d.slice(0, -FRAMES_SUFFIX.length) : d;
    return HOST_RE.test(host) || ENTITY_RE.test(host);
  };
  // `*` is every site, as in `*,~example.com##+js(…)`.
  const positives = domains.filter((d) => !d.startsWith('~') && d !== '*');
  const negatives = domains.filter((d) => d.startsWith('~')).map((d) => d.slice(1));

  if (exception) {
    if (!domains.length) add(set.exceptions, '', key);
    for (const d of positives) if (valid(d)) add(set.exceptions, d, key);
    return true;
  }

  const hosts = positives.filter(valid);
  if (positives.length && !hosts.length) {
    // Only regex or path-qualified domains, which Velum cannot match.
    set.skipped.invalid++;
    return true;
  }
  if (!hosts.length) set.generic.add(key);
  for (const h of hosts) add(isFrames(h) ? set.frames : set.specific, h, key);
  // `a.com,~b.a.com##+js(x)`: an exception for the negated subdomain.
  // Single labels count too: `~localhost`, or a whole ending (`~edu`).
  for (const d of negatives) if (valid(d) || /^[a-z0-9-]+$/.test(d)) add(set.exceptions, d, key);
  return true;
}

/** A copy whose sets can be added to: the exceptions are shared by every list. */
const copyExceptions = (map: Map<string, Set<string>>) => new Map([...map].map(([host, keys]) => [host, new Set(keys)]));

/** Merges exception maps (exceptions from every list apply to all lists). */
export function mergeExceptions(sets: ScriptletSet[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const s of sets) for (const [host, keys] of s.exceptions) for (const k of keys) add(out, host, k);
  return out;
}

// ── Emission ────────────────────────────────────────────────────────────────

/** The host and each parent domain: `a.b.c` → `a.b.c`, `b.c`, `c`; `a.b>>` → `a.b>>`, `b>>`. */
function parentDomains(host: string): string[] {
  if (isFrames(host)) return parentDomains(host.slice(0, -FRAMES_SUFFIX.length)).map((h) => h + FRAMES_SUFFIX);
  if (isEntity(host)) return [host];
  const labels = host.split('.');
  return labels.map((_, i) => labels.slice(i).join('.'));
}

export interface ScriptletFile {
  /** Path relative to `public/`, e.g. `scriptlets/ads-easylist/setConstant.js`. */
  file: string;
  /** Exact hosts: the file is registered on these (and their subdomains). */
  hosts: string[];
  /** `entity.*` hosts: the file is injected on navigation to a matching site. */
  entities: string[];
  /** Generic calls: the file is registered on every site. */
  all: boolean;
  code: string;
  calls: number;
}

export interface ScriptletIndex {
  files: ScriptletFile[];
  /** Calls for the frames inside a site (`scriptlets/<rulesetId>.frames.json`), or null when the list has none. */
  frames: ScriptletTable | null;
  /** Hosts (incl. entities and `host>>`) with at least one scriptlet after exceptions. */
  hosts: number;
  /** Distinct (host, call) pairs plus generic calls. */
  calls: number;
}

interface Table {
  calls: string[];
  callIndex: Map<string, number>;
  hosts: Map<string, number[]>;
  generic: number[];
}

function newTable(): Table {
  return { calls: [], callIndex: new Map(), hosts: new Map(), generic: [] };
}

function indexOf(t: Table, key: string): number {
  let i = t.callIndex.get(key);
  if (i === undefined) {
    i = t.calls.length;
    t.calls.push(key);
    t.callIndex.set(key, i);
  }
  return i;
}

/** Hosts per generated file; larger tables are sharded to keep page cost low. */
export const MAX_HOSTS_PER_FILE = 1000;

/**
 * Shard key: the second-level label (`example` for `a.example.com`, `google`
 * for `google.*`). A host, its subdomains and its entity form share a key, so
 * one page never needs the same call from two shards.
 */
export function shardKey(host: string): string {
  const labels = (isEntity(host) ? host.slice(0, -2) : host).split('.');
  return (isEntity(host) ? labels.at(-1) : labels.at(-2)) ?? host;
}

export interface SiteExceptions {
  /** Sites where every scriptlet is disabled (`$document`, `$elemhide`, `$jsinject`…). */
  noScriptletHosts?: Iterable<string>;
  /** Sites where generic scriptlets are disabled (`$generichide`). */
  genericHideHosts?: Iterable<string>;
}

/**
 * Applies exceptions and groups calls by implementation, then shards large
 * tables by `shardKey`.
 */
export function emitScriptletFiles(
  rulesetId: string,
  set: ScriptletSet,
  exceptions: Map<string, Set<string>>,
  sites: SiteExceptions = {},
  maxHosts = MAX_HOSTS_PER_FILE,
): ScriptletIndex {
  const noScriptletHosts = sites.noScriptletHosts ?? [];
  const except = copyExceptions(exceptions);
  for (const h of noScriptletHosts) {
    add(except, h, ALL_SCRIPTLETS);
    if (set.frames.size) add(except, h + FRAMES_SUFFIX, ALL_SCRIPTLETS);
  }
  const everywhere = except.get('') ?? new Set<string>();
  if (everywhere.has(ALL_SCRIPTLETS)) return { files: [], frames: null, hosts: 0, calls: 0 };

  // Exceptions on the host itself or a parent domain are resolved here; those
  // on subdomains or entities must be checked in the page.
  const lifted = (host: string, key: string) => {
    if (everywhere.has(key)) return true;
    for (const p of parentDomains(host)) {
      const keys = except.get(p);
      if (keys && (keys.has(key) || keys.has(ALL_SCRIPTLETS))) return true;
    }
    return false;
  };

  // implementation name → host → call keys, and generic call keys.
  const byFn = new Map<string, { site: Map<string, string[]>; generic: string[] }>();
  const groupFor = (key: string) => {
    const [name] = JSON.parse(key) as ScriptletCall;
    const fn = scriptletFunction(name)!.name;
    let g = byFn.get(fn);
    if (!g) byFn.set(fn, (g = { site: new Map(), generic: [] }));
    return g;
  };

  let hostsWithCalls = 0;
  let calls = 0;
  for (const [host, keys] of [...set.specific].sort(([a], [b]) => a.localeCompare(b))) {
    let any = false;
    for (const key of [...keys].sort()) {
      if (lifted(host, key)) continue;
      const site = groupFor(key).site;
      site.set(host, [...(site.get(host) ?? []), key]);
      any = true;
      calls++;
    }
    if (any) hostsWithCalls++;
  }
  for (const key of [...set.generic].sort()) {
    if (everywhere.has(key)) continue;
    groupFor(key).generic.push(key);
    calls++;
  }

  // Calls for the frames inside a site: one table for the list. Its exceptions name the
  // frame's own host (`~host` in the filter) as well as the site, so none can be left out.
  const inside = newTable();
  for (const [site, keys] of [...set.frames].sort(([a], [b]) => a.localeCompare(b))) {
    const kept = [...keys].sort().filter((key) => !lifted(site, key));
    if (!kept.length) continue;
    inside.hosts.set(site, kept.map((key) => indexOf(inside, key)));
    hostsWithCalls++;
    calls += kept.length;
  }
  const frames: ScriptletTable | null = inside.calls.length
    ? {
        calls: inside.calls.map((k) => JSON.parse(k) as ScriptletCall),
        hosts: Object.fromEntries(inside.hosts),
        generic: [],
        except: pageExceptions(inside, except, () => true),
      }
    : null;

  const files: ScriptletFile[] = [];
  for (const [fnName, group] of [...byFn].sort(([a], [b]) => a.localeCompare(b))) {
    const anyKey = group.generic[0] ?? [...group.site.values()][0]![0]!;
    const fn = scriptletFunction((JSON.parse(anyKey) as ScriptletCall)[0])!;

    // Pack shard-key buckets into files of at most `maxHosts` hosts.
    const buckets = new Map<string, string[]>();
    for (const host of group.site.keys()) {
      const k = shardKey(host);
      buckets.set(k, [...(buckets.get(k) ?? []), host]);
    }
    const shards: string[][] = [];
    let current: string[] = [];
    for (const hosts of [...buckets.values()]) {
      if (current.length && current.length + hosts.length > maxHosts) {
        shards.push(current);
        current = [];
      }
      current.push(...hosts);
    }
    if (current.length) shards.push(current);

    const label = `${rulesetId} · ${fnName}`;
    for (const [i, hosts] of shards.entries()) {
      const t = newTable();
      for (const h of hosts) t.hosts.set(h, group.site.get(h)!.map((k) => indexOf(t, k)));
      const keys = new Set(hosts.map(shardKey));
      // A registered script does not know which page its frame is in, so an exception for the
      // frames inside a site (`host>>#@#+js(…)`) lifts only calls of filters written the same way.
      const relevant = (e: string) => !isFrames(e) && (isEntity(e) || keys.has(shardKey(e)));
      files.push({
        file: `scriptlets/${rulesetId}/${fnName}${shards.length > 1 ? `.${i + 1}` : ''}.js`,
        hosts: hosts.filter((h) => !isEntity(h)),
        entities: hosts.filter(isEntity),
        all: false,
        calls: t.calls.length,
        code: renderScript(label, t, pageExceptions(t, except, relevant), fn),
      });
    }
    if (group.generic.length) {
      const t = newTable();
      for (const k of group.generic) t.generic.push(indexOf(t, k));
      // The file holds only generic calls, so `$generichide` lifts all of it.
      const genericExcept = copyExceptions(except);
      for (const h of sites.genericHideHosts ?? []) add(genericExcept, h, ALL_SCRIPTLETS);
      files.push({
        file: `scriptlets/${rulesetId}/${fnName}.any.js`,
        hosts: [],
        entities: [],
        all: true,
        calls: t.calls.length,
        code: renderScript(label, t, pageExceptions(t, genericExcept, (e) => !isFrames(e)), fn),
      });
    }
  }
  return { files, frames, hosts: hostsWithCalls, calls };
}

/**
 * Exceptions the page must evaluate, as call indexes into the table (or -1
 * for "all scriptlets"). Exceptions on a table host or its parents were
 * already applied; ones on subdomains and entities remain.
 */
function pageExceptions(
  t: Table,
  except: Map<string, Set<string>>,
  relevant: (host: string) => boolean,
): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const [host, keys] of except) {
    if (!host || !relevant(host)) continue;
    const idx = keys.has(ALL_SCRIPTLETS)
      ? [-1]
      : [...keys].map((k) => t.callIndex.get(k)).filter((i): i is number => i !== undefined);
    if (idx.length) out[host] = idx;
  }
  return out;
}

/**
 * The generated script. It resolves the page hostname against the table
 * (host, parent domains and `entity.*` forms, like the cosmetic engine), drops
 * excepted calls and invokes the implementation once per distinct call.
 * ES5 on purpose: it is prepended to library code of unknown syntax level and
 * must not introduce strict mode.
 */
function renderScript(label: string, t: Table, exceptions: Record<string, number[]>, fn: ScriptletFn): string {
  const { source } = fn;
  if (!source.startsWith(`function ${fn.name}(`)) {
    throw new Error(`unexpected scriptlet source shape for ${fn.name}`);
  }
  const calls = t.calls.map((k) => JSON.parse(k) as ScriptletCall);
  const hosts = Object.fromEntries(t.hosts);
  return `// Velum scriptlets: ${label}.
// Generated by scripts/build-lists.ts. Implementation: ${fn.origin}.
(function () {
var CALLS = ${JSON.stringify(calls)};
var HOSTS = ${JSON.stringify(hosts)};
var GENERIC = ${JSON.stringify(t.generic)};
var EXCEPT = ${JSON.stringify(exceptions)};
var host = String(location.hostname).toLowerCase().replace(/\\.$/, '');
if (!host) return;
var labels = host.split('.'), cands = [], run = GENERIC.slice(), skip = {}, done = {}, i, j, k, c;
for (i = 0; i < labels.length; i++) cands.push(labels.slice(i).join('.'));
for (i = 0; i < labels.length; i++) for (k = 1; k <= 2; k++) if (labels.length - i - k >= 1) cands.push(labels.slice(i, labels.length - k).join('.') + '.*');
for (i = 0; i < cands.length; i++) {
  c = cands[i];
  if (Object.prototype.hasOwnProperty.call(HOSTS, c)) run = run.concat(HOSTS[c]);
  if (Object.prototype.hasOwnProperty.call(EXCEPT, c)) for (j = 0; j < EXCEPT[c].length; j++) { if (EXCEPT[c][j] < 0) return; skip[EXCEPT[c][j]] = 1; }
}
for (i = 0; i < run.length; i++) {
  if (skip[run[i]] || done[run[i]]) continue;
  done[run[i]] = 1;
  var call = CALLS[run[i]], args = call.slice(1);
  try { ${fn.name}({ name: call[0], args: args, engine: 'extension', version: ${JSON.stringify(SCRIPTLETS_VERSION)}, verbose: false, domainName: host }, args); } catch (e) {}
}
${source}
})();
`;
}

// ── Runners (calls that arrive as data) ─────────────────────────────────────

export interface RunnerFile {
  /** Path relative to `public/`, e.g. `scriptlets/lib/setConstant.js`. */
  file: string;
  code: string;
}

/**
 * One file per scriptlet implementation, carrying code only. Filter
 * updates add scriptlet calls as data; the background injects the bundled
 * runner and passes it the calls, so no code ever arrives with an update.
 * `RUN_FILE` goes after them and runs the calls (see `scriptlet-runner.ts`).
 * Also returns `scriptlets/lib/index.json`: scriptlet name → implementation.
 */
export function emitRunners(names: Iterable<string>): { files: RunnerFile[]; index: Record<string, string> } {
  const index: Record<string, string> = {};
  const files = new Map<string, RunnerFile>();
  for (const name of [...new Set(names)].sort()) {
    const fn = scriptletFunction(name);
    if (!fn || !fn.source.startsWith(`function ${fn.name}(`)) continue;
    index[name] = fn.name;
    if (files.has(fn.name)) continue;
    files.set(fn.name, {
      file: `scriptlets/lib/${fn.name}.js`,
      code: `// Velum scriptlet runner: ${fn.name}. Used by filter updates; the calls arrive as data.
// Generated by scripts/build-lists.ts. Implementation: ${fn.origin}.
(function () {
var KEY = ${JSON.stringify(RUNNER_GLOBAL)}, reg = Object.prototype.hasOwnProperty.call(globalThis, KEY) ? globalThis[KEY] : null;
if (!reg || typeof reg !== 'object') {
  reg = {};
  try { Object.defineProperty(globalThis, KEY, { value: reg, configurable: true, enumerable: false, writable: false }); } catch (e) { return; }
}
reg[${JSON.stringify(fn.name)}] = function (calls, host) {
  for (var i = 0; i < calls.length; i++) {
    var call = calls[i], args = call.slice(1);
    try { ${fn.name}({ name: call[0], args: args, engine: 'extension', version: ${JSON.stringify(SCRIPTLETS_VERSION)}, verbose: false, domainName: host }, args); } catch (e) {}
  }
};
${fn.source}
})();
`,
    });
  }
  const run: RunnerFile = {
    file: RUN_FILE,
    code: `// Velum scriptlet runner: runs the calls the background handed over, with the implementations injected before this file.
// Generated by scripts/build-lists.ts. See src/engine/scriptlet-runner.ts.
(function () {
var KEY = ${JSON.stringify(RUNNER_GLOBAL)}, reg = Object.prototype.hasOwnProperty.call(globalThis, KEY) ? globalThis[KEY] : null;
if (!reg || typeof reg !== 'object') return;
var job = reg[${JSON.stringify(RUN_KEY)}];
if (!job || job === true) { reg[${JSON.stringify(RUN_KEY)}] = true; return; }
try { delete globalThis[KEY]; } catch (e) {}
for (var fn in job.calls) if (typeof reg[fn] === 'function') reg[fn](job.calls[fn], job.host);
})();
`,
  };
  return { files: [...files.values(), run], index };
}
