/** `$urlskip` filters of the enabled lists (background side). See `url-skip-core.ts`. */
import { browser } from 'wxt/browser';
import { net } from './net';
import { regexSupported } from './regex-support';
import { isSkippable, isSkipRule, skipFile, skipRules, type SkipFilter } from './url-skip-core';
import { UNWRAP_PAGE } from './unwrap';
import { ENGINE_KEY, type EngineStatus } from './rulesets';
import { kv } from '../platform/ext';

const files = new Map<string, Promise<SkipFilter[]>>();

function filtersOf(rulesetId: string): Promise<SkipFilter[]> {
  let p = files.get(rulesetId);
  if (!p) {
    p = fetch(browser.runtime.getURL(skipFile(rulesetId) as '/'))
      .then((r) => (r.ok ? (r.json() as Promise<SkipFilter[]>) : []))
      .catch(() => []);
    files.set(rulesetId, p);
  }
  return p;
}

/** Rules for the `$urlskip` filters of the `enabled` rulesets, or none while link unwrapping is off. */
export async function syncUrlSkips(enabled: readonly string[], unwrapLinks: boolean): Promise<void> {
  const all = unwrapLinks
    ? (await Promise.all(enabled.map(async (id) => (await filtersOf(id)).map((f) => ({ ...f, rulesetId: id }))))).flat()
    : [];
  // One expression the browser refuses would reject every rule.
  const usable = await Promise.all(
    all.map(({ condition: c }) => c.regexFilter === undefined || regexSupported(c.regexFilter, c.isUrlFilterCaseSensitive === true)),
  );
  const next = skipRules(
    all.filter((_, i) => usable[i]),
    browser.runtime.getURL(UNWRAP_PAGE as '/'),
  ) as Browser.declarativeNetRequest.Rule[];
  const current = (await net().getDynamicRules()).filter((r) => isSkipRule(r.id)).sort((a, b) => a.id - b.id);
  const key = (rules: Browser.declarativeNetRequest.Rule[]) =>
    JSON.stringify(
      rules.map(({ id, priority, action, condition: c }) => [
        id,
        priority,
        action.redirect?.transform?.username ?? action.redirect?.regexSubstitution,
        c.urlFilter,
        c.regexFilter,
        c.requestDomains,
        c.excludedRequestDomains,
        c.isUrlFilterCaseSensitive ?? false,
      ]),
    );
  if (key(current) === key(next)) return;
  await net().updateDynamicRules({ removeRuleIds: current.map((r) => r.id), addRules: next });
}

/** Whether a filter of this enabled list sends `url` to the unwrap page. */
export async function isSkippedBy(rulesetId: string, url: string): Promise<boolean> {
  const engine = await kv.get<EngineStatus | null>(ENGINE_KEY, null);
  return !!engine?.enabled.includes(rulesetId) && isSkippable(url, await filtersOf(rulesetId));
}
