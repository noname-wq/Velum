/**
 * Keeps enabled static rulesets in line with the user's filter-list choices,
 * within Chrome's static-rule budget. Firefox's `webRequest` engine has no
 * budget (`net.ts`): every list the user picks is on.
 */
import { net, USES_WEBREQUEST } from './net';
import { COMPILED, type CompiledList } from '../lists/compiled';
import { CATALOG } from '../lists/catalog';
import { getListOverrides, isEnabled } from '../lists/state';
import { kv } from '../platform/ext';

export const ENGINE_KEY = 'engine';

export interface EngineStatus {
  /** Rulesets currently enabled in the browser. */
  enabled: string[];
  /** Lists the user enabled that did not fit the browser's rule budget. */
  overBudget: string[];
  /** Static rules still available to the extension after syncing (null when unknown or unlimited). */
  availableRules: number | null;
  /** The engine has no static-rule budget (Firefox). */
  unlimited?: boolean;
  error: string | null;
  syncedAt: number;
}

/** Lists the user wants on, in catalogue order, that exist in this build. */
export function desiredLists(overrides: Record<string, boolean>): CompiledList[] {
  return CATALOG.filter((l) => isEnabled(l.id, overrides))
    .map((l) => COMPILED.lists.find((c) => c.id === l.id))
    .filter((c): c is CompiledList => c !== undefined);
}

/**
 * Plans which rulesets to enable given the rules that are free once everything
 * is disabled. Lists are admitted in catalogue order (most important first).
 */
export function planRulesets(
  wanted: CompiledList[],
  budget: number,
): { enable: string[]; overBudget: string[] } {
  const enable: string[] = [];
  const overBudget: string[] = [];
  let left = budget;
  for (const list of wanted) {
    if (list.networkRules <= left) {
      enable.push(list.rulesetId);
      left -= list.networkRules;
    } else {
      overBudget.push(list.id);
    }
  }
  return { enable, overBudget };
}

export async function syncRulesets(): Promise<EngineStatus> {
  const dnr = net();
  const status: EngineStatus = {
    enabled: [],
    overBudget: [],
    availableRules: null,
    error: null,
    syncedAt: Date.now(),
  };
  try {
    const [current, available, overrides] = await Promise.all([
      dnr.getEnabledRulesets(),
      dnr.getAvailableStaticRuleCount(),
      getListOverrides(),
    ]);
    const inUse = current.reduce(
      (n, id) => n + (COMPILED.lists.find((l) => l.rulesetId === id)?.networkRules ?? 0),
      0,
    );
    const plan = planRulesets(desiredLists(overrides), available + inUse);
    const disable = current.filter((id) => !plan.enable.includes(id));
    const enable = plan.enable.filter((id) => !current.includes(id));
    if (enable.length || disable.length) {
      await dnr.updateEnabledRulesets({ enableRulesetIds: enable, disableRulesetIds: disable });
    }
    status.enabled = await dnr.getEnabledRulesets();
    status.overBudget = plan.overBudget;
    if (USES_WEBREQUEST) status.unlimited = true;
    else status.availableRules = await dnr.getAvailableStaticRuleCount();
  } catch (err) {
    status.error = err instanceof Error ? err.message : String(err);
  }
  await kv.set(ENGINE_KEY, status);
  return status;
}
