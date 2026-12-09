/**
 * Filter updates, read side: the verified update in effect, as the engine
 * modules see it (background and dashboard). The background writes it (see
 * `updates.ts`) only after the signature and every field have been checked.
 */
import { browser } from 'wxt/browser';
import { isExtension, kv } from '../platform/ext';
import { COMPILED } from '../lists/compiled';
import type { ListPatch, UpdatePayload } from './updates-core';

/** `storage.local`: the update in effect (`StoredUpdate`). */
export const UPDATE_KEY = 'filterUpdate';
/** `storage.local`: dynamic rule id → [rulesetId, source filter] of the update rules in effect. */
export const UPDATE_RULES_KEY = 'filterUpdateRules';

export interface StoredUpdate {
  payload: UpdatePayload;
  /** When it was downloaded and verified (ms epoch). */
  receivedAt: number;
}

let current: Promise<UpdatePayload | null> | null = null;
let origins: Promise<Record<number, [string, string]>> | null = null;
const listeners = new Set<() => void>();

if (isExtension) {
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (UPDATE_KEY in changes) {
      current = null;
      for (const fn of listeners) fn();
    }
    if (UPDATE_RULES_KEY in changes) origins = null;
  });
}

/** The update in effect for this build, or null. */
export function activeUpdate(): Promise<UpdatePayload | null> {
  current ??= kv
    .get<StoredUpdate | null>(UPDATE_KEY, null)
    .then((s) => (s && s.payload.buildId === COMPILED.buildId ? s.payload : null))
    .catch(() => null);
  return current;
}

/** Changes the update in effect makes to one list. */
export async function listPatch(rulesetId: string): Promise<ListPatch | undefined> {
  return (await activeUpdate())?.lists[rulesetId];
}

/** Calls `fn` when the update in effect changes (caches built on it must be dropped). */
export function onUpdateChange(fn: () => void): void {
  listeners.add(fn);
}

/** Where the rules of the update in effect come from: id → [rulesetId, source filter]. */
export function updateRuleOrigins(): Promise<Record<number, [string, string]>> {
  origins ??= kv.get<Record<number, [string, string]>>(UPDATE_RULES_KEY, {}).catch(() => ({}));
  return origins;
}
