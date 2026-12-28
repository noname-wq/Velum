/**
 * The user's own filters: “My filters” (written in the dashboard) and filter
 * lists the user subscribes to by URL. This module is the pure model shared by
 * the dashboard and the offscreen document (which compile), and the background
 * (which applies).
 *
 * Compiling happens in an extension page, never in the background: network
 * filters go through the same DNR converter as the bundled lists, which is too
 * large for the service worker. Each source is stored compiled
 * (`userDataKey(id)`), and the background applies it:
 *
 * - network filters as dynamic rules (ids `USER_RULE_BASE`…), within
 *   `USER_CAPS`; a source's rules are all-or-nothing, My filters first;
 * - `$popup` filters by the background itself when a page opens a tab (`popups.ts`);
 * - element hiding (site-specific, procedural and generic, the latter lazily by
 *   class and id like the bundled lists) with user-origin `insertCSS`;
 * - scriptlets through the bundled code-only runners (`scriptlets/lib/`);
 *   subscriptions may not use `trusted-*` scriptlets.
 *
 * Exceptions written by the user (`host#@#sel`, `@@||host^$elemhide`,
 * `$generichide`, `$jsinject`, `host#@#+js()`) also lift what the bundled lists
 * do on those sites. They follow the same scopes as the bundled lists: no
 * page changes at the Relaxed level, on paused sites or where the user turned
 * them off.
 */
import { ANY_KEY, genericKey } from './generic';
import type { ScriptletFrame } from './host-patterns';
import type { ScriptletCall } from './page-activity-core';
import { frameHostKeys, FRAMES_SUFFIX, scriptletHostKeys } from './page-activity-core';
import { splitAdgArgs, splitUboArgs } from './scriptlet-args';
import { isKnownScriptlet, isTrustedOnly, resolveCall } from './scriptlet-calls';
import { EXTENDED_SYNTAX, type SelectorChecks } from './selectors';
import { isPlainSelector, validateRule, type DynamicRule, type NetRule } from './updates-core';
import { pageExceptionHost, pageExceptionRule, popupRuleOf, splitPopup, type SourcedPopupRule } from './popups-core';
import { converterFilter, isBadfilter } from '../lists/network-options';
import { CHROMIUM_MV3_ENV, evalCondition, FIREFOX_ENV } from '../lists/preprocess';
import { isSupportedHtmlFilter } from './html-filter-core';
import type { ModifierData } from './modifiers-core';
import { t, type MessageKey, type Text } from '../i18n';
import {
  COSMETIC_ONLY_OPTIONS,
  COSMETIC_RE,
  ELEMHIDE_OPTIONS,
  GENERICHIDE_OPTIONS,
  HOSTS_RE,
  NO_SCRIPTLET_OPTIONS,
  PLAIN_HOST_RE,
  SITE_EXCEPTION_RE,
} from '../lists/syntax';

import { USER_RULE_BASE, USER_RULE_END } from './user-filters-ids';
import { MAX_SUBSCRIPTIONS, subscriptionUrl } from './subscription-url';

export { MAX_SUBSCRIPTIONS, subscriptionUrl };

export type { ScriptletCall };
export { isUserRule, USER_RULE_BASE, USER_RULE_END, USER_RULES_KEY } from './user-filters-ids';

// ── Storage ─────────────────────────────────────────────────────────────────

/** `storage.local`: what the user wrote and subscribed to (`UserFilterSettings`). */
export const USER_FILTERS_KEY = 'userFilters';
/** `storage.local`: one compiled source (`CompiledFilters`), per source id. */
export const userDataKey = (sourceId: string) => `userFilterData:${sourceId}`;
export const isUserDataKey = (key: string) => key.startsWith('userFilterData:');
/** `storage.local`: how the user's network filters were applied (`UserRulesStatus`). */
export const USER_STATUS_KEY = 'userFilterStatus';

/** Source id of “My filters”. */
export const MINE = 'mine';
/** Version of the compiled format; data in another format is compiled again. */
export const USER_FORMAT = 1;
/**
 * Raised when filters start to work that the compiler left out before (1: `$from=`, and in Firefox
 * `$replace`, `$redirect-rule` and `$cname`; 2: `host>>` in scriptlet filters). My filters compiled
 * with a lower one stay in use until they are compiled again.
 */
export const USER_SYNTAX = 2;

/**
 * What the user's filters may use of the browser's dynamic-rule limits
 * (30,000 rules, 5,000 of them redirect or header rules, 1,000 regex rules),
 * after filter updates (`UPDATE_CAPS`) and Velum's own rules.
 */
export const USER_CAPS = { rules: USER_RULE_END - USER_RULE_BASE, regex: 800, unsafe: 3500 } as const;
export type UserCaps = { [K in keyof typeof USER_CAPS]: number };

/** Largest subscribed list Velum downloads. */
export const MAX_LIST_BYTES = 10 * 1024 * 1024;
/** Largest text “My filters” may hold. */
export const MAX_MINE_BYTES = 1024 * 1024;
/** Problems kept per source (the count covers all of them). */
export const MAX_PROBLEMS = 200;
/** Subscriptions are downloaded again after this long. */
export const REFRESH_AFTER_MS = 24 * 60 * 60 * 1000;

export interface Subscription {
  /** Short random id; the source id of the subscription. */
  id: string;
  url: string;
  /** `! Title:` of the list, or its address. */
  title: string;
  enabled: boolean;
  addedAt: number;
  /** Set by the organisation's policy (`managed-core.ts`): always on, cannot be removed. Never stored. */
  managed?: true;
}

/** A random id for a new subscription; also names its stored data. */
export const newSubscriptionId = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return [...bytes].map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, 10);
};

export interface UserFilterSettings {
  /** Whether “My filters” apply. */
  enabled: boolean;
  /** The text of “My filters”, as written. */
  text: string;
  subscriptions: Subscription[];
}

export const DEFAULT_USER_FILTERS: UserFilterSettings = { enabled: true, text: '', subscriptions: [] };

/** Ruleset-like id the rest of Velum knows a source by (request log, page activity, counters). */
export const userRulesetId = (sourceId: string) => `user-${sourceId}`;
export const isUserRuleset = (rulesetId: string) => rulesetId.startsWith('user-');
export const sourceIdOf = (rulesetId: string) => rulesetId.slice('user-'.length);

// ── Compiled form ───────────────────────────────────────────────────────────

export interface Problem {
  /** 1-based line of the source text. */
  line: number;
  filter: string;
  /** As written when compiled (English in the background, the offscreen document and at build time). */
  message: string;
  /** The message by key, shown in the interface language; absent for the converter's own messages. */
  text?: Text;
  /** `error`: the filter does nothing. `warning`: it applies, but not fully as written. */
  level: 'error' | 'warning';
}

export interface CompiledFilters {
  format: typeof USER_FORMAT;
  /** `USER_SYNTAX` of the compiler; absent in data from before it was recorded. */
  syntax?: number;
  compiledAt: number;
  /** Filter lines (not comments or blank lines). */
  filters: number;
  /** Network filters converted to DNR rules (without ids). */
  network: { rule: NetRule; source: string }[];
  /** `$popup` filters (`popups-core.ts`); absent in data compiled before Velum applied them. */
  popups?: SourcedPopupRule[];
  /** host (or `entity.*`) → hiding selectors. */
  specific: Record<string, string[]>;
  /** host (or `entity.*`) → procedural selectors. */
  procedural: Record<string, string[]>;
  /** host (or `entity.*`) → HTML filters (the text after `##^`); Firefox only (`html-filter.ts`). */
  html?: Record<string, string[]>;
  /** `$replace`, `$redirect-rule` and `$cname` filters; Firefox only (`modifiers.ts`). */
  modifiers?: ModifierData;
  /** Generic hiding: `.class`, `#id` or `ANY_KEY` → selectors (see `generic.ts`). */
  generic: Record<string, string[]>;
  /** host (or `entity.*`, `''` for every site) → selectors lifted there, from every list. */
  lifted: Record<string, string[]>;
  /** host (or `entity.*`, either with `>>` for the frames inside the site, `ANY_KEY` for every site) → scriptlet calls. */
  scriptlets: Record<string, ScriptletCall[]>;
  /** host (or `''`) → the user's own scriptlet calls lifted there. */
  scriptletExcept: Record<string, ScriptletCall[]>;
  /** Site exceptions (`@@||host^$elemhide`, `$generichide`, `$jsinject`, `host#@#+js()`). */
  sites: { noCosmetics: string[]; noGeneric: string[]; noScriptlets: string[] };
  /** The first `MAX_PROBLEMS` problems. */
  problems: Problem[];
  problemCount: number;
  /** Subscriptions: the list's own `! Title:`. */
  title?: string;
}

/** A compiled source as stored: the compiled filters, or why compiling failed. */
export interface StoredSource {
  data?: CompiledFilters;
  /** Subscriptions: when the list was last downloaded successfully. */
  fetchedAt?: number;
  /** Subscriptions: when the last download was tried. */
  checkedAt?: number;
  /** What went wrong with the last download (the previous data stays in use). */
  error?: string;
  /** `error` by key, when Velum wrote it. */
  errorText?: Text;
}

// ── Parsing ─────────────────────────────────────────────────────────────────

const HOST_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const ENTITY_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.\*$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const isSiteHost = (h: string) => HOST_RE.test(h) || ENTITY_RE.test(h) || IPV4_RE.test(h);

/** `!#if` tokens the user's filters see: those of the browser. */
export const userEnv = (firefox: boolean): ReadonlySet<string> => (firefox ? FIREFOX_ENV : CHROMIUM_MV3_ENV);

export interface ParseOptions {
  /** May use `trusted-*` scriptlets (My filters; never subscriptions). */
  trusted: boolean;
  checks: SelectorChecks;
  /** Scriptlet names the bundled runners implement (`scriptlets/lib/index.json`). */
  scriptletNames: ReadonlySet<string>;
  /** Compiled for Firefox, where HTML filters (`##^`) run. */
  firefox?: boolean;
}

/** A network filter waiting for the DNR converter, with the line it came from. */
export interface NetworkLine {
  line: number;
  /** Filter text given to the converter. */
  filter: string;
  /** Filter as written (hosts-file lines become `||host^`). */
  source: string;
}

export interface ParsedFilters extends Omit<CompiledFilters, 'format' | 'syntax' | 'compiledAt' | 'network' | 'popups' | 'problems' | 'problemCount'> {
  networkLines: NetworkLine[];
  /** `$popup` filters, as the converter takes them (`splitPopup`). */
  popupLines: NetworkLine[];
  problems: Problem[];
}

function push<T>(map: Record<string, T[]>, key: string, value: T, same: (a: T, b: T) => boolean = (a, b) => a === b) {
  const list = (map[key] ??= []);
  if (!list.some((v) => same(v, value))) list.push(value);
}

const sameCall = (a: ScriptletCall, b: ScriptletCall) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Parses the user's filter text. Cosmetic and scriptlet filters are compiled
 * here; network filters are returned for the DNR converter (see
 * `applyConversion`). Every filter Velum cannot apply as written is reported
 * with its line.
 */
export function parseFilters(text: string, options: ParseOptions): ParsedFilters {
  const out: ParsedFilters = {
    filters: 0,
    networkLines: [],
    popupLines: [],
    specific: {},
    procedural: {},
    ...(options.firefox ? { html: {} } : {}),
    generic: {},
    lifted: {},
    scriptlets: {},
    scriptletExcept: {},
    sites: { noCosmetics: [], noGeneric: [], noScriptlets: [] },
    problems: [],
  };
  const sites = { noCosmetics: new Set<string>(), noGeneric: new Set<string>(), noScriptlets: new Set<string>() };
  const stack: boolean[] = [];
  const env = userEnv(options.firefox ?? false);
  const lines = text.split(/\r?\n/);

  for (const [i, raw] of lines.entries()) {
    const n = i + 1;
    const line = raw.trim();
    const problem = (key: MessageKey, vars?: Text['vars'], level: Problem['level'] = 'error') =>
      out.problems.push({ line: n, filter: line, ...lintText(key, vars), level });
    if (line.startsWith('!#if ')) {
      stack.push(evalCondition(line.slice(5), env));
      continue;
    }
    if (line === '!#else') {
      if (stack.length) stack[stack.length - 1] = !stack[stack.length - 1];
      continue;
    }
    if (line === '!#endif') {
      stack.pop();
      continue;
    }
    if (!line || line.startsWith('!') || line.startsWith('[') || !stack.every(Boolean)) continue;
    if (line.startsWith('#') && !/^#@?[#?$%]/.test(line)) continue;
    out.filters++;

    const c = COSMETIC_RE.exec(line);
    if (c) {
      const [, domainsPart = '', rawSep = '', body = ''] = c;
      const domains = domainsPart ? domainsPart.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean) : [];
      const positives = domains.filter((d) => !d.startsWith('~'));
      const negatives = domains.filter((d) => d.startsWith('~')).map((d) => d.slice(1));
      const bad = domains.map((d) => d.replace(/^~/, '')).filter((d) => !isSiteHost(d.endsWith(FRAMES_SUFFIX) ? d.slice(0, -FRAMES_SUFFIX.length) : d));
      if (bad.length) {
        problem('lint_bad_domain', { domain: bad[0]! });
        continue;
      }
      const exception = rawSep.includes('@');
      const inside = domains.find((d) => d.endsWith(FRAMES_SUFFIX));

      // Scriptlets: `##+js(…)` (uBlock Origin) and `#%#//scriptlet(…)` (AdGuard).
      const ubo = (rawSep === '##' || rawSep === '#@#') && /^\+js\((.*)\)$/.exec(body);
      const adg = (rawSep === '#%#' || rawSep === '#@%#') && /^\/\/scriptlet\((.*)\)$/.exec(body);
      // The frames inside a site (`example.com>>`): for scriptlets named in the filter only.
      if (inside && !(ubo ? ubo[1]!.trim() : adg && adg[1]!.trim())) {
        problem('lint_frames_scriptlets_only', { domain: inside.replace(/^~/, '') });
        continue;
      }
      if (ubo || adg) {
        const parts = ubo ? (ubo[1]!.trim() ? splitUboArgs(ubo[1]!.trim()) : []) : splitAdgArgs(adg ? adg[1]! : '');
        if (!parts) {
          problem('lint_scriptlet_args');
          continue;
        }
        if (!parts.length) {
          // `host#@#+js()`: no scriptlets at all on the site.
          if (!exception) problem('lint_scriptlet_name_missing');
          else if (!positives.length) problem('lint_scriptlet_off_needs_domain');
          else for (const h of positives) sites.noScriptlets.add(h);
          continue;
        }
        const [rawName = '', ...args] = parts;
        const known = (name: string) => options.scriptletNames.has(name);
        const call = resolveCall(rawName, args, ubo ? 'ubo' : 'adg', known);
        if (!call) {
          const form = isKnownScriptlet(rawName, ubo ? 'ubo' : 'adg', known);
          problem(form ? 'lint_scriptlet_form' : 'lint_scriptlet_unknown', { name: rawName.trim() });
          continue;
        }
        if (!exception && isTrustedOnly(call[0]) && !options.trusted) {
          problem('lint_scriptlet_trusted', { name: rawName.trim() });
          continue;
        }
        if (exception) {
          if (!positives.length) push(out.scriptletExcept, '', call, sameCall);
          for (const h of positives) push(out.scriptletExcept, h, call, sameCall);
          problem('lint_scriptlet_lift', undefined, 'warning');
          continue;
        }
        if (!positives.length && negatives.length) {
          problem('lint_scriptlet_except');
          continue;
        }
        if (!positives.length) push(out.scriptlets, ANY_KEY, call, sameCall);
        for (const h of positives) push(out.scriptlets, h, call, sameCall);
        for (const h of negatives) push(out.scriptletExcept, h, call, sameCall);
        continue;
      }
      if (rawSep.includes('%')) {
        problem('lint_js_filter');
        continue;
      }
      if (rawSep.includes('$')) {
        problem('lint_css_injection');
        continue;
      }
      if (body.startsWith('^')) {
        const selector = body.slice(1).trim();
        if (!out.html) problem('lint_html_filter');
        else if (!isSupportedHtmlFilter(selector, options.checks)) problem('lint_html_unsupported');
        else if (exception) for (const h of positives.length ? positives : ['']) push(out.lifted, h, `^${selector}`);
        else if (!positives.length) problem('lint_html_needs_domain');
        else {
          for (const h of positives) push(out.html, h, selector);
          for (const h of negatives) push(out.lifted, h, `^${selector}`);
        }
        continue;
      }
      if (!body.trim()) {
        problem('lint_selector_missing');
        continue;
      }
      const plain = options.checks.isValidSelector(body) && isPlainSelector(body);
      if (exception) {
        if (!plain && (/[{}]/.test(body) || !options.checks.isSupportedProcedural(body))) {
          problem('lint_selector_invalid');
          continue;
        }
        if (!positives.length) push(out.lifted, '', body);
        for (const h of positives) push(out.lifted, h, body);
        continue;
      }
      if (!plain) {
        // Procedural selectors run in a content script; braces never belong in one.
        if (!/[{}]/.test(body) && options.checks.isSupportedProcedural(body)) {
          if (!positives.length) {
            problem('lint_procedural_needs_domain');
            continue;
          }
          for (const h of positives) push(out.procedural, h, body);
          for (const h of negatives) push(out.lifted, h, body);
          continue;
        }
        problem(EXTENDED_SYNTAX.test(body) || /:style\(/.test(body) ? 'lint_procedural_unsupported' : 'lint_css_invalid');
        continue;
      }
      if (!positives.length && negatives.length) {
        // Hiding everywhere except some sites: generic, lifted on those sites.
        push(out.generic, genericKey(body) ?? ANY_KEY, body);
        for (const h of negatives) push(out.lifted, h, body);
        continue;
      }
      if (!positives.length) push(out.generic, genericKey(body) ?? ANY_KEY, body);
      for (const h of positives) push(out.specific, h, body);
      for (const h of negatives) push(out.lifted, h, body);
      continue;
    }

    const hosts = HOSTS_RE.exec(line);
    if (hosts?.[1]) {
      if (hosts[1] !== 'localhost' && hosts[1] !== '0.0.0.0') out.networkLines.push({ line: n, filter: `||${hosts[1]}^`, source: `||${hosts[1]}^` });
      continue;
    }
    const bare = line.startsWith('*.') ? line.slice(2) : line;
    if (PLAIN_HOST_RE.test(bare) && !line.includes('/')) {
      out.networkLines.push({ line: n, filter: `||${bare}^`, source: `||${bare}^` });
      continue;
    }

    const ex = SITE_EXCEPTION_RE.exec(line);
    if (ex?.[1] && ex[2] && !isBadfilter(line)) {
      const opts = ex[2].split(',').map((o) => o.trim().toLowerCase());
      const host = ex[1].toLowerCase();
      if (opts.some((o) => ELEMHIDE_OPTIONS.includes(o))) sites.noCosmetics.add(host);
      else if (opts.some((o) => GENERICHIDE_OPTIONS.includes(o))) sites.noGeneric.add(host);
      if (opts.some((o) => NO_SCRIPTLET_OPTIONS.includes(o))) sites.noScriptlets.add(host);
      if (opts.every((o) => COSMETIC_ONLY_OPTIONS.includes(o))) continue;
    }
    const { popup, rest } = splitPopup(converterFilter(line));
    if (popup) out.popupLines.push({ line: n, filter: popup, source: line });
    if (rest) out.networkLines.push({ line: n, filter: rest, source: line });
  }

  // A domain-less `#@#sel` lifts the selector everywhere: drop it from this source.
  const everywhere = new Set(out.lifted[''] ?? []);
  if (everywhere.size) {
    for (const map of [out.generic, out.specific, out.procedural]) {
      for (const [k, list] of Object.entries(map)) {
        const kept = list.filter((s) => !everywhere.has(s));
        if (kept.length) map[k] = kept;
        else delete map[k];
      }
    }
  }
  out.sites = {
    noCosmetics: [...sites.noCosmetics].sort(),
    noGeneric: [...sites.noGeneric].sort(),
    noScriptlets: [...sites.noScriptlets].sort(),
  };
  return out;
}

/** What the DNR converter made of the network filters. */
export interface Conversion {
  /** Converted rules, each with the filter text it came from. */
  rules: { rule: { id?: number } & NetRule; source: string }[];
  /** Filters the converter rejected, and why. */
  errors: { filter: string; message: string }[];
}

/** A problem's message and its key. */
export const lintText = (key: MessageKey, vars?: Text['vars']): Pick<Problem, 'message' | 'text'> => ({
  message: t(key, vars),
  text: vars ? { key, vars } : { key },
});

/** Turns `Error` messages of the converter into one readable sentence. */
export function conversionMessage(message: string): string {
  const m = /^"?(.*?)"? in the rule: ".*"$/s.exec(message);
  const text = (m?.[1] ?? message).replace(/^"|"$/g, '').trim();
  return text ? text[0]!.toUpperCase() + text.slice(1) : t('lint_cannot_express');
}

/**
 * Pairs the converter's output with the network lines: rules are checked and
 * kept with their source filter; filters that failed or produced no rule are
 * reported on their line.
 */
export function applyConversion(parsed: ParsedFilters, conversion: Conversion): Pick<CompiledFilters, 'network'> & { problems: Problem[] } {
  const byFilter = new Map<string, NetworkLine[]>();
  for (const l of parsed.networkLines) byFilter.set(l.filter, [...(byFilter.get(l.filter) ?? []), l]);
  const problems: Problem[] = [];
  const explained = new Set<string>();
  const network: CompiledFilters['network'] = [];
  for (const { rule, source } of conversion.rules) {
    const { id: _, ...plain } = rule;
    const line = byFilter.get(source)?.[0];
    try {
      validateRule(plain);
    } catch (err) {
      problems.push({ line: line?.line ?? 0, filter: source, message: (err as Error).message, level: 'error' });
      explained.add(source);
      continue;
    }
    network.push({ rule: plain, source: line?.source ?? source });
    explained.add(source);
  }
  for (const e of conversion.errors) {
    const lines = byFilter.get(e.filter);
    explained.add(e.filter);
    for (const l of lines ?? [{ line: 0, filter: e.filter, source: e.filter }]) {
      problems.push({ line: l.line, filter: l.source, message: conversionMessage(e.message), level: 'error' });
    }
  }
  for (const l of parsed.networkLines) {
    if (explained.has(l.filter)) continue;
    // `$badfilter` lines cancel other filters and produce no rule of their own.
    if (isBadfilter(l.filter)) continue;
    problems.push({ line: l.line, filter: l.source, ...lintText('lint_no_rule'), level: 'error' });
  }
  return { network, problems };
}

/** The pop-up rules of a source: its converted `$popup` filters and the sites its page exceptions name. */
function applyPopups(parsed: ParsedFilters, conversion: Conversion): { popups: SourcedPopupRule[]; problems: Problem[] } {
  const { network, problems } = applyConversion({ ...parsed, networkLines: parsed.popupLines }, conversion);
  const popups = network.flatMap(({ rule, source }) => {
    const popup = popupRuleOf(rule);
    return popup ? [{ rule: popup, source }] : [];
  });
  for (const { source } of parsed.networkLines) {
    const host = pageExceptionHost(source);
    if (host) popups.push({ rule: pageExceptionRule(host), source });
  }
  return { popups, problems };
}

/** Puts a parsed source and its converted network and pop-up filters together. */
export function compiledFrom(
  parsed: ParsedFilters,
  conversion: Conversion,
  now = Date.now(),
  title?: string,
  popupConversion: Conversion = { rules: [], errors: [] },
): CompiledFilters {
  const { network, problems } = applyConversion(parsed, conversion);
  const { popups, problems: popupProblems } = applyPopups(parsed, popupConversion);
  const all = [...parsed.problems, ...problems, ...popupProblems].sort((a, b) => a.line - b.line);
  const { networkLines: _, popupLines: __, problems: ___, ...rest } = parsed;
  return {
    format: USER_FORMAT,
    syntax: USER_SYNTAX,
    compiledAt: now,
    ...rest,
    network,
    popups,
    problems: all.slice(0, MAX_PROBLEMS),
    problemCount: all.length,
    ...(title ? { title } : {}),
  };
}

/** The `! Title:` of a filter list, if it has one. */
export function listTitle(text: string): string | undefined {
  const m = /^!\s*Title\s*:\s*(.+)$/im.exec(text.slice(0, 4096));
  return m?.[1]?.trim().slice(0, 120) || undefined;
}

// ── Network budget ──────────────────────────────────────────────────────────

export interface UserRulesPlan {
  /** Dynamic rules to install, ids from `USER_RULE_BASE`. */
  rules: DynamicRule[];
  /** Dynamic rule id → [rulesetId, source filter]. */
  origins: Record<number, [string, string]>;
  /** Sources whose network filters did not fit `USER_CAPS` (none of their rules apply). */
  skipped: string[];
}

const isUnsafe = (r: NetRule) => r.action.type === 'redirect' || r.action.type === 'modifyHeaders';

export function networkCost(network: CompiledFilters['network']): UserCaps {
  return {
    rules: network.length,
    regex: network.filter((n) => typeof n.rule.condition.regexFilter === 'string').length,
    unsafe: network.filter((n) => isUnsafe(n.rule)).length,
  };
}

/**
 * Plans the network rules of the enabled sources in order (My filters first,
 * then subscriptions as listed). A source's rules are all-or-nothing: if they
 * do not fit what is left of the caps, none apply and later sources may still fit.
 */
export function planUserRules(sources: readonly UserSource[], caps: UserCaps = USER_CAPS): UserRulesPlan {
  const plan: UserRulesPlan = { rules: [], origins: {}, skipped: [] };
  const left = { ...caps, rules: Math.min(caps.rules, USER_RULE_END - USER_RULE_BASE) };
  for (const { rulesetId, data } of sources) {
    if (!data.network.length) continue;
    const cost = networkCost(data.network);
    if ((Object.keys(cost) as (keyof UserCaps)[]).some((k) => cost[k] > left[k])) {
      plan.skipped.push(rulesetId);
      continue;
    }
    for (const k of Object.keys(cost) as (keyof UserCaps)[]) left[k] -= cost[k];
    for (const { rule, source } of data.network) {
      const id = USER_RULE_BASE + plan.rules.length;
      plan.rules.push({ ...rule, id });
      plan.origins[id] = [rulesetId, source];
    }
  }
  return plan;
}

// ── Lookups ─────────────────────────────────────────────────────────────────

export interface UserSource {
  rulesetId: string;
  data: CompiledFilters;
}

/** The enabled sources, merged for lookups. */
export interface UserView {
  sources: UserSource[];
  /** host (or `entity.*`, `''`) → selectors lifted there, from every list. */
  lifted: Map<string, Set<string>>;
  /** host (or `''`) → keys (`JSON.stringify`) of the user's own scriptlet calls lifted there. */
  scriptletExcept: Map<string, Set<string>>;
  noCosmetics: string[];
  noGeneric: string[];
  noScriptlets: string[];
  /** Whether any source has generic hiding keyed by a class or id (needs `generic.js`). */
  keyedGeneric: boolean;
}

export function userView(sources: readonly UserSource[]): UserView {
  const lifted = new Map<string, Set<string>>();
  const scriptletExcept = new Map<string, Set<string>>();
  const sites = { noCosmetics: new Set<string>(), noGeneric: new Set<string>(), noScriptlets: new Set<string>() };
  let keyedGeneric = false;
  for (const { data } of sources) {
    for (const [host, sels] of Object.entries(data.lifted)) {
      const set = lifted.get(host) ?? new Set<string>();
      for (const s of sels) set.add(s);
      lifted.set(host, set);
    }
    for (const [host, calls] of Object.entries(data.scriptletExcept)) {
      const set = scriptletExcept.get(host) ?? new Set<string>();
      for (const c of calls) set.add(JSON.stringify(c));
      scriptletExcept.set(host, set);
    }
    for (const k of ['noCosmetics', 'noGeneric', 'noScriptlets'] as const) for (const h of data.sites[k]) sites[k].add(h);
    if (Object.keys(data.generic).some((k) => k !== ANY_KEY)) keyedGeneric = true;
  }
  return {
    sources: [...sources],
    lifted,
    scriptletExcept,
    noCosmetics: [...sites.noCosmetics].sort(),
    noGeneric: [...sites.noGeneric].sort(),
    noScriptlets: [...sites.noScriptlets].sort(),
    keyedGeneric,
  };
}

export const EMPTY_VIEW: UserView = userView([]);

/** Host keys a page on `hostname` falls under: the host, its parents and `entity.*` forms. */
const siteKeys = (hostname: string) => scriptletHostKeys(hostname);

/** Selectors the user lifted on `hostname` (from every list, the bundled ones too). */
export function liftedOn(view: UserView, hostname: string): Set<string> {
  const out = new Set(view.lifted.get('') ?? []);
  for (const key of siteKeys(hostname)) for (const s of view.lifted.get(key) ?? []) out.add(s);
  return out;
}

/** Whether generic hiding is off on `hostname` by a site exception of the user (`$generichide`). */
export function userGenericOff(view: UserView, hostname: string): boolean {
  if (!view.noGeneric.length) return false;
  const set = new Set(view.noGeneric);
  return siteKeys(hostname).some((k) => set.has(k));
}

/**
 * Stored data is checked again where it is applied: a hiding selector goes
 * into `<selector>{display:none!important}` and must not be able to close it.
 */
const safeSelector = (selector: string, kind: 'specific' | 'procedural') =>
  kind === 'specific' ? isPlainSelector(selector) : selector.length > 0 && !/[{}]/.test(selector);

export interface UserSelector {
  rulesetId: string;
  /** Host key the selector is filed under (null for generic ones). */
  host: string | null;
  selector: string;
}

/** Site-specific (or procedural) selectors of the user's sources for a page on `hostname`. */
export function userSiteSelectors(view: UserView, hostname: string, kind: 'specific' | 'procedural'): UserSelector[] {
  if (!view.sources.length) return [];
  const lifted = liftedOn(view, hostname);
  const keys = siteKeys(hostname);
  const out: UserSelector[] = [];
  for (const { rulesetId, data } of view.sources) {
    const map = data[kind];
    for (const host of keys) {
      if (!Object.hasOwn(map, host)) continue;
      for (const selector of map[host]!) {
        if (!lifted.has(selector) && safeSelector(selector, kind)) out.push({ rulesetId, host, selector });
      }
    }
  }
  return out;
}

/**
 * Generic selectors of the user's sources filed under `keys` (plus those that
 * wait for no key when `any`), minus those lifted on `hostname`.
 */
export function userGenericSelectors(view: UserView, hostname: string, keys: Iterable<string>, any: boolean): UserSelector[] {
  if (!view.sources.length || userGenericOff(view, hostname)) return [];
  const lifted = liftedOn(view, hostname);
  const lookup = [...keys, ...(any ? [ANY_KEY] : [])];
  const out: UserSelector[] = [];
  const seen = new Set<string>();
  for (const { rulesetId, data } of view.sources) {
    for (const key of lookup) {
      if (!Object.hasOwn(data.generic, key)) continue;
      for (const selector of data.generic[key]!) {
        if (lifted.has(selector) || seen.has(selector) || !isPlainSelector(selector)) continue;
        seen.add(selector);
        out.push({ rulesetId, host: null, selector });
      }
    }
  }
  return out;
}

/**
 * Scriptlet calls of the user's sources that run on a page of `hostname`, each with its host key (null: every site).
 * `site`: for a frame, the page it is in, whose `host>>` filters apply too.
 */
export function userScriptletCalls(
  view: UserView,
  hostname: string,
  site: string | null = null,
): { rulesetId: string; call: ScriptletCall; host: string | null }[] {
  if (!view.sources.length) return [];
  const keys = frameHostKeys(hostname, site);
  const except = new Set(view.scriptletExcept.get('') ?? []);
  for (const k of keys) for (const c of view.scriptletExcept.get(k) ?? []) except.add(c);
  const out: { rulesetId: string; call: ScriptletCall; host: string | null }[] = [];
  const seen = new Set<string>();
  for (const { rulesetId, data } of view.sources) {
    for (const key of [...keys, ANY_KEY]) {
      if (!Object.hasOwn(data.scriptlets, key)) continue;
      for (const call of data.scriptlets[key]!) {
        const id = JSON.stringify(call);
        if (except.has(id) || seen.has(id)) continue;
        seen.add(id);
        out.push({ rulesetId, call, host: key === ANY_KEY ? null : key });
      }
    }
  }
  return out;
}

/** The same for a frame: one without an address of its own gets the calls of `host>>` filters only. */
export const userFrameCalls = (view: UserView, { hostname, site, blank }: ScriptletFrame) =>
  userScriptletCalls(view, hostname, site).filter((c) => !blank || c.host?.endsWith(FRAMES_SUFFIX));

/** Filters behind modifier rules: the converter may make several rules of one. */
const modifierSources = (d: ModifierData) => new Set([...d.replace, ...d.redirects, ...d.noUncloak].map((f) => f.source)).size;

/** Counts for the dashboard. */
export function compiledCounts(data: CompiledFilters) {
  const size = (m: Record<string, unknown[]>) => Object.values(m).reduce((n, l) => n + l.length, 0);
  return {
    network: data.network.length + (data.popups?.length ?? 0) + (data.modifiers ? modifierSources(data.modifiers) : 0),
    hiding: size(data.specific) + size(data.procedural) + size(data.generic) + size(data.html ?? {}),
    scriptlets: size(data.scriptlets),
  };
}

// ── Status ──────────────────────────────────────────────────────────────────

/** How the user's network filters were applied (`USER_STATUS_KEY`). */
export interface UserRulesStatus {
  /** Dynamic rules in effect. */
  rules: number;
  /** Sources whose network filters did not fit the rule budget. */
  skipped: string[];
  /** Sources the browser rejected, and why. */
  rejected: Record<string, string>;
  /** Regular-expression filters the browser cannot run (left out). */
  unsupported: { rulesetId: string; filter: string }[];
}

// ── Offscreen compiling ─────────────────────────────────────────────────────

/** A source for the offscreen document to compile: “My filters” text, or a list to download. */
export interface CompileJob {
  id: string;
  text?: string;
  url?: string;
  trusted: boolean;
}

export interface CompileResult {
  id: string;
  data?: CompiledFilters;
  error?: string;
  errorText?: Text;
}

export interface CompileMessage {
  type: 'userFilters:compile';
  target: 'offscreen';
  jobs: CompileJob[];
}

export const isCompileMessage = (m: unknown): m is CompileMessage =>
  (m as Partial<CompileMessage> | null)?.type === 'userFilters:compile' &&
  (m as CompileMessage).target === 'offscreen' &&
  Array.isArray((m as CompileMessage).jobs);
