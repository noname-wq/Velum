/**
 * Compiles the user's filters in an extension page (the dashboard or the
 * offscreen document): cosmetic and scriptlet filters through
 * `user-filters-core.ts`, network filters through the same DNR converter as
 * the bundled lists. Never imported by the background or the popup: the
 * converter is large.
 */
import { Filter, FilterConverter } from '@adguard/dnr-converter';
import { browser } from 'wxt/browser';
import { isExtension } from '../platform/ext';
import { TextError } from '../i18n';
import { selectorChecks } from './selectors';
import {
  compiledFrom,
  lintText,
  listTitle,
  MAX_LIST_BYTES,
  parseFilters,
  subscriptionUrl,
  userEnv,
  type CompiledFilters,
  type Conversion,
  type NetworkLine,
  type ParsedFilters,
} from './user-filters-core';
import { isModifier, modifierData, readModifier } from './modifiers-compile';
import { applyConditionals, resolveIncludes } from '../lists/preprocess';

/** Where `$redirect` resources are served from (`scripts/lib/redirects.ts`). */
const REDIRECTS_PATH = '/redirects';

/** Longest wait for one file of a list, so a server that never answers cannot hold up the other lists. */
const DOWNLOAD_MS = 60_000;

/** Whether the page's CSS engine parses a selector list. */
function parses(selector: string): boolean {
  try {
    document.createDocumentFragment().querySelector(selector);
    return true;
  } catch {
    return false;
  }
}

const checks = selectorChecks(parses);

let names: Promise<ReadonlySet<string>> | null = null;

/** Scriptlet names the bundled runners implement. */
function scriptletNames(): Promise<ReadonlySet<string>> {
  // The design preview has no packaged files: every scriptlet is unknown there.
  names ??= (isExtension ? fetch(browser.runtime.getURL('/scriptlets/lib/index.json' as '/')) : Promise.reject(new Error('preview')))
    .then((r) => r.json() as Promise<Record<string, string>>)
    .then((index) => new Set(Object.keys(index)))
    .catch(() => new Set<string>());
  return names;
}

interface ConverterError {
  message: string;
  rule?: { originalText?: string; getText?: () => string };
}

/** Text of the filter an error of the converter is about. */
function errorFilter(e: ConverterError): string | null {
  const text = e.rule?.originalText ?? e.rule?.getText?.();
  if (text) return text;
  return /in the rule: "(.*)"$/s.exec(e.message)?.[1] ?? null;
}

/** Network filters → DNR rules, each with the filter it came from. */
async function convert(filters: string[]): Promise<Conversion> {
  if (!filters.length) return { rules: [], errors: [] };
  const converter = new FilterConverter();
  const [result] = await converter.convert([new Filter(1, filters.join('\n'))], {
    resourcesPath: REDIRECTS_PATH,
    withSourceMap: true,
  });
  if (!result) return { rules: [], errors: [] };
  const declarative = (await result.ruleset.getDeclarativeRules()) as unknown as Conversion['rules'][number]['rule'][];
  const rules: Conversion['rules'] = [];
  for (const rule of declarative) {
    const [first] = await result.ruleset.getRulesById(rule.id!);
    if (first) rules.push({ rule, source: first.sourceRule });
  }
  const errors: Conversion['errors'] = [];
  for (const e of [...result.errors, ...result.limitations] as ConverterError[]) {
    const filter = errorFilter(e);
    if (filter) errors.push({ filter, message: e.message });
  }
  return { rules, errors };
}

/**
 * Takes `$replace`, `$redirect-rule` and `$cname` filters out of the network
 * filters and compiles them where they work: in Firefox. Subscribed lists may
 * not edit responses, as they may not use `trusted-*` scriptlets.
 */
async function compileModifiers(parsed: ParsedFilters, trusted: boolean): Promise<void> {
  const lines = parsed.networkLines.filter((l) => isModifier(l.filter));
  if (!lines.length) return;
  parsed.networkLines = parsed.networkLines.filter((l) => !lines.includes(l));
  const nameIn = (filter: string) => `$${/[$,](replace|redirect-rule|cname)\b/i.exec(filter)![1]!.toLowerCase()}`;
  const problem = (l: NetworkLine, key: 'lint_firefox_filter' | 'lint_scriptlet_trusted' | 'lint_filter_unsupported') =>
    parsed.problems.push({ line: l.line, filter: l.source, ...lintText(key, { name: nameIn(l.filter) }), level: 'error' });
  const read = lines.flatMap((l) => {
    const modifier = import.meta.env.FIREFOX ? readModifier(l.filter) : null;
    if (!import.meta.env.FIREFOX) problem(l, 'lint_firefox_filter');
    else if (!modifier) problem(l, 'lint_filter_unsupported');
    else if (modifier.kind === 'replace' && !trusted) problem(l, 'lint_scriptlet_trusted');
    else return [{ l, modifier: { ...modifier, source: l.source } }];
    return [];
  });
  if (!read.length) return;
  const { rules } = await convert([...new Set(read.map(({ modifier }) => modifier.filter))]);
  const { data, missing } = modifierData(read.map(({ modifier }) => modifier), rules);
  parsed.modifiers = data;
  for (const { l, modifier } of read) if (missing.includes(modifier)) problem(l, 'lint_filter_unsupported');
}

export interface CompileOptions {
  /** May use `trusted-*` scriptlets: My filters, never subscriptions. */
  trusted: boolean;
  title?: string;
}

/** Compiles filter text. Every filter Velum cannot apply as written is reported in `problems`. */
export async function compileFilters(text: string, options: CompileOptions): Promise<CompiledFilters> {
  const parsed = parseFilters(text, { trusted: options.trusted, checks, scriptletNames: await scriptletNames(), firefox: import.meta.env.FIREFOX });
  await compileModifiers(parsed, options.trusted);
  const conversion = await convert(parsed.networkLines.map((l) => l.filter));
  const popups = await convert(parsed.popupLines.map((l) => l.filter));
  return compiledFrom(parsed, conversion, Date.now(), options.title, popups);
}

/**
 * Downloads a subscribed list: no cookies, no referrer, no identifiers. Its
 * `!#include` files must be on the same origin, as in uBlock Origin.
 */
export async function downloadList(address: string): Promise<string> {
  const url = subscriptionUrl(address);
  if (!url) throw new TextError('filters_err_not_web_address');
  const get = async (href: string) => {
    const res = await fetch(href, { credentials: 'omit', cache: 'no-cache', referrerPolicy: 'no-referrer', redirect: 'follow', signal: AbortSignal.timeout(DOWNLOAD_MS) });
    if (!res.ok) throw new TextError('filters_err_status', { status: String(res.status) });
    const text = await res.text();
    if (text.length > MAX_LIST_BYTES) throw new TextError('filters_err_list_too_large');
    if (/^\s*<(?:!doctype|html)/i.test(text)) throw new TextError('filters_err_web_page');
    return text;
  };
  const env = userEnv(import.meta.env.FIREFOX);
  const top = applyConditionals(await get(url.href), env);
  return resolveIncludes(top, url.href, async (href) => applyConditionals(await get(href), env));
}

/** Downloads and compiles a subscribed list. */
export async function compileSubscription(address: string): Promise<CompiledFilters> {
  const text = await downloadList(address);
  return compileFilters(text, { trusted: false, title: listTitle(text) });
}
