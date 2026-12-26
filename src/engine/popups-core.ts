/**
 * Pop-up filters (`$popup`): the pure part, shared by the list compiler, the
 * compiler of the user's filters and the background (`popups.ts`).
 *
 * A `$popup` filter is about the address of a tab a page opens. Network rules
 * cannot tell such a tab from a link followed in place, so these filters never
 * become DNR rules: the compilers convert them on their own (as frame filters,
 * which take the same options), keep them in `popups/<rulesetId>.json` or
 * `CompiledFilters.popups`, and the background matches them itself when a page
 * opens a tab. Conditions and priorities mean the same as in DNR.
 *
 * `$popunder` (the page that opened the tab turns into an ad) is not supported.
 */
import { matchedRequestDomain, matchesCondition, hostMatches, type RuleCondition } from './dnr-match';
import { filterText } from './request-log-core';

/** A compiled pop-up filter: `block` closes the tab, `allow` keeps it. */
export interface PopupRule {
  priority?: number;
  action: { type: string; [k: string]: unknown };
  condition: { [k: string]: unknown };
}

/** A rule with the filter it came from (`{host}` stands for the matched domain in merged rules). */
export interface SourcedPopupRule {
  rule: PopupRule;
  source: string;
  /** Its number in the list (`PopupMatch.ruleId`) when that is not its place: set where a filter update changed the list. */
  id?: number;
}

/** Where a list's compiled pop-up filters are served from (`SourcedPopupRule[]`). */
export const popupFile = (rulesetId: string) => `/popups/${rulesetId}.json`;

// ── Filter syntax ───────────────────────────────────────────────────────────

const OPTIONS_RE = /^~?[\w-]+(?:=[^,]*)?(?:,~?[\w-]+(?:=[^,]*)?)*$/;

/** Options that name what is requested; a filter with several of them applies to each. */
const TYPE_OPTIONS = new Set([
  'popup', 'popunder', 'document', 'doc', 'subdocument', 'frame', 'script', 'image', 'stylesheet', 'css',
  'xmlhttprequest', 'xhr', 'object', 'object-subrequest', 'font', 'media', 'ping', 'beacon', 'websocket', 'webrtc', 'other',
]);
const isType = (option: string) => TYPE_OPTIONS.has(option.replace(/^~/, ''));

/** Splits a network filter into its pattern and options; null when it has none. */
function optionsOf(filter: string): { pattern: string; options: string[] } | null {
  const at = filter.lastIndexOf('$');
  if (at < 0) return null;
  const text = filter.slice(at + 1).trim();
  return OPTIONS_RE.test(text) ? { pattern: filter.slice(0, at), options: text.split(',') } : null;
}

/**
 * Takes the pop-up part out of a network filter. `popup` is the filter to
 * convert for pop-ups (null when it has no `$popup`), `rest` the filter for
 * its other request types (null when `$popup` was the only one).
 */
export function splitPopup(filter: string): { popup: string | null; rest: string | null } {
  const parsed = optionsOf(filter);
  const names = parsed?.options.map((o) => o.toLowerCase()) ?? [];
  if (!parsed || !names.includes('popup')) return { popup: null, rest: filter };
  const join = (options: string[]) => `${parsed.pattern}$${options.join(',')}`;
  // Frame filters take every option a pop-up filter may have, exceptions included.
  const popup = join(['subdocument', ...parsed.options.filter((_, i) => !isType(names[i]!))]);
  const others = parsed.options.filter((_, i) => names[i] !== 'popup' && names[i] !== 'popunder');
  return { popup, rest: others.some((o) => isType(o.toLowerCase()) && !o.startsWith('~')) ? join(others) : null };
}

const PAGE_EXCEPTION_RE = /^@@\|\|([\w.-]+)\^?\$/;

/** The site of a page exception (`@@||site^$document`), which also lets the site open any tab; null for other filters. */
export function pageExceptionHost(filter: string): string | null {
  const host = PAGE_EXCEPTION_RE.exec(filter)?.[1];
  const options = optionsOf(filter)?.options.map((o) => o.toLowerCase());
  if (!host || !options?.some((o) => o === 'document' || o === 'doc')) return null;
  return options.every(isType) ? host.toLowerCase() : null;
}

/** Priority of an exception with no other condition, as the DNR converter sets it (above blocks, below `$important`). */
const EXCEPTION_PRIORITY = 100_101;

/** The rule for a page exception: tabs that pages of `host` open are kept. */
export const pageExceptionRule = (host: string): PopupRule => ({
  priority: EXCEPTION_PRIORITY,
  action: { type: 'allow' },
  condition: { initiatorDomains: [host], resourceTypes: ['main_frame'] },
});

/** Turns a converted frame rule into the pop-up rule it stands for; null when it neither blocks nor allows. */
export function popupRuleOf(rule: PopupRule): PopupRule | null {
  if (rule.action.type !== 'block' && rule.action.type !== 'allow') return null;
  return {
    ...(rule.priority !== undefined ? { priority: rule.priority } : {}),
    action: { type: rule.action.type },
    condition: { ...rule.condition, resourceTypes: ['main_frame'] },
  };
}

// ── Matching ────────────────────────────────────────────────────────────────

/** The enabled pop-up filters of one list, or of one source of the user's filters. */
export interface PopupSource {
  rulesetId: string;
  rules: readonly SourcedPopupRule[];
}

export interface PopupMatch {
  rulesetId: string;
  /** Number of the filter in its source: its 1-based place in the compiled list, those of an update after it. */
  ruleId: number;
  action: 'block' | 'allow';
  /** The filter, with the matched domain filled in. */
  filter: string;
}

/**
 * The filter that decides about a tab opened at `url` by a page on one of
 * `openers` (the site in the address bar and the frame that opened the tab).
 * As in DNR the highest priority wins, across lists, and an exception wins a tie.
 */
export function matchPopup(url: string, openers: readonly string[], sources: readonly PopupSource[]): PopupMatch | null {
  let best: { rulesetId: string; index: number; priority: number; entry: SourcedPopupRule } | null = null;
  for (const { rulesetId, rules } of sources) {
    for (const [index, entry] of rules.entries()) {
      const priority = entry.rule.priority ?? 1;
      const allows = entry.rule.action.type === 'allow';
      if (best && (priority < best.priority || (priority === best.priority && !(allows && best.entry.rule.action.type !== 'allow')))) continue;
      const condition = entry.rule.condition as RuleCondition;
      if (!openers.some((initiatorHost) => matchesCondition(condition, { url, type: 'main_frame', initiatorHost }))) continue;
      best = { rulesetId, index, priority, entry };
    }
  }
  if (!best) return null;
  const { rule, source } = best.entry;
  const domain = matchedRequestDomain(rule.condition as RuleCondition, new URL(url).hostname);
  const ref = { rulesetId: best.rulesetId, ruleId: best.entry.id ?? best.index + 1, at: 0, ...(domain ? { domain } : {}) };
  return {
    rulesetId: best.rulesetId,
    ruleId: ref.ruleId,
    action: rule.action.type === 'allow' ? 'allow' : 'block',
    filter: filterText(source, ref) ?? '',
  };
}

// ── The user's choices ──────────────────────────────────────────────────────

interface SiteChoice {
  enabled: boolean;
  allow?: string[];
}

/**
 * Whether the user's choices keep a tab whatever the filters say: Velum is
 * paused on the site that opened it or on the one it shows, the opener has an
 * exception for that host, or a “Fix this site” test in the opener's tab lets
 * it through. Entries cover subdomains, as in the network rules.
 */
export function keptByUser(
  targetHost: string,
  openerHost: string,
  sites: Record<string, SiteChoice>,
  test: { all: boolean; hosts: string[] } | null,
): boolean {
  if (test && (test.all || test.hosts.some((h) => hostMatches(targetHost, h)))) return true;
  return Object.entries(sites).some(([site, s]) => {
    const opener = hostMatches(openerHost, site);
    if (!s.enabled) return opener || hostMatches(targetHost, site);
    return opener && !!s.allow?.some((h) => hostMatches(targetHost, h));
  });
}

/** Whether two addresses are the same page: fragments aside, and `http` as `https`, since browsers upgrade links by themselves. */
export function sameAddress(a: string, b: string): boolean {
  try {
    const [x, y] = [new URL(a), new URL(b)];
    x.hash = y.hash = '';
    const plain = (u: URL) => u.href.replace(/^http:/, 'https:');
    return plain(x) === plain(y);
  } catch {
    return false;
  }
}
