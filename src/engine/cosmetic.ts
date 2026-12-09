/**
 * Cosmetic filtering (element hiding).
 *
 * - Generic selectors: one registered content script per sync, carrying the
 *   precompiled CSS files of enabled lists. The browser injects them natively at
 *   document_start, so there is no per-page JavaScript cost.
 * - Site-specific selectors: looked up per frame on navigation commit and
 *   injected with `scripting.insertCSS` as a USER-origin sheet, which page
 *   styles cannot override.
 */
import { browser } from 'wxt/browser';
import { COMPILED, type CompiledList, type SpecificSelectors } from '../lists/compiled';

const GENERIC_SCRIPT_ID = 'velum-generic-cosmetics';
const HOST_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

/** Host plus parent domains, and `name.*` entity forms (e.g. `google.*`). */
export function hostCandidates(hostname: string): string[] {
  const labels = hostname.toLowerCase().replace(/\.$/, '').split('.');
  const out: string[] = [];
  for (let i = 0; i < labels.length - 1; i++) out.push(labels.slice(i).join('.'));
  // Entities: strip one or two trailing labels (covers .com and .co.uk).
  for (let i = 0; i < labels.length; i++) {
    for (const k of [1, 2]) {
      if (labels.length - i - k >= 1) out.push(`${labels.slice(i, labels.length - k).join('.')}.*`);
    }
  }
  return out;
}

export function matchesAny(hostname: string, hosts: ReadonlySet<string>): boolean {
  return hostCandidates(hostname).some((h) => hosts.has(h));
}

/** `*://host/*` and `*://*.host/*` for each valid host. */
export function excludePatterns(hosts: Iterable<string>): string[] {
  const out: string[] = [];
  for (const h of new Set(hosts)) {
    if (!HOST_RE.test(h)) continue;
    out.push(`*://${h}/*`, `*://*.${h}/*`);
  }
  return out;
}

function enabledLists(enabledRulesets: string[]): CompiledList[] {
  return COMPILED.lists.filter((l) => enabledRulesets.includes(l.rulesetId));
}

export async function syncGenericCosmetics(enabledRulesets: string[], pausedHosts: string[]): Promise<void> {
  const lists = enabledLists(enabledRulesets);
  const css = lists.filter((l) => l.genericSelectors > 0).map((l) => `cosmetic/${l.rulesetId}.css`);
  const exclude = excludePatterns([
    ...pausedHosts,
    ...lists.flatMap((l) => [...l.genericHideHosts, ...l.elemHideHosts]),
  ]);

  await browser.scripting.unregisterContentScripts({ ids: [GENERIC_SCRIPT_ID] }).catch(() => {});
  if (!css.length) return;
  await browser.scripting.registerContentScripts([
    {
      id: GENERIC_SCRIPT_ID,
      css,
      matches: ['http://*/*', 'https://*/*'],
      excludeMatches: exclude,
      allFrames: true,
      runAt: 'document_start',
      persistAcrossSessions: true,
    },
  ]);
}

// ── Site-specific ───────────────────────────────────────────────────────────

const specificCache = new Map<string, Promise<SpecificSelectors>>();

function loadSpecific(rulesetId: string): Promise<SpecificSelectors> {
  let p = specificCache.get(rulesetId);
  if (!p) {
    p = fetch(browser.runtime.getURL(`/cosmetic/${rulesetId}.json` as '/'))
      .then((r) => r.json() as Promise<SpecificSelectors>)
      .catch(() => ({}));
    specificCache.set(rulesetId, p);
  }
  return p;
}

/** Site-specific CSS for a hostname across the enabled lists. */
export async function specificCss(hostname: string, enabledRulesets: string[]): Promise<string> {
  const candidates = hostCandidates(hostname);
  const selectors = new Set<string>();
  for (const list of enabledLists(enabledRulesets)) {
    if (!list.specificHosts) continue;
    if (list.elemHideHosts.length && matchesAny(hostname, new Set(list.elemHideHosts))) continue;
    const map = await loadSpecific(list.rulesetId);
    for (const c of candidates) for (const sel of map[c] ?? []) selectors.add(sel);
  }
  // One rule per selector: an unsupported selector then only voids itself.
  return [...selectors].map((sel) => `${sel}{display:none!important}`).join('\n');
}

export async function injectSpecific(
  tabId: number,
  frameId: number,
  hostname: string,
  enabledRulesets: string[],
): Promise<void> {
  const css = await specificCss(hostname, enabledRulesets);
  if (!css) return;
  await browser.scripting
    .insertCSS({ target: { tabId, frameIds: [frameId] }, css, origin: 'USER' })
    .catch(() => {
      /* frame gone or restricted page */
    });
}
