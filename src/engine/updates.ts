/**
 * Filter updates between releases, background side (see `updates-core.ts`).
 *
 * - Checking: every 6 hours (an alarm) and on “Check now”, the background asks
 *   for `<UPDATE_URL><buildId>.json`. The request carries no cookies, no
 *   referrer and no identifier beyond the build id, which every installation
 *   of a release shares. A file that does not verify against the bundled
 *   public key, or fails validation, changes nothing.
 * - Applying: the verified update is stored (`UPDATE_KEY`) and `syncEngine`
 *   applies it: network changes through `syncUpdateRules`, element hiding and
 *   scriptlets through the engine modules, which read it (`updates-data.ts`).
 * - Rolling back: turning updates off, a new release (another build id) or a
 *   rule the browser rejects removes the update rules, switches the bundled
 *   rules back on and drops the stored update.
 */
import { browser } from 'wxt/browser';
import { net } from './net';
import { kv } from '../platform/ext';
import { CATALOG, rulesetIdFor } from '../lists/catalog';
import { BUILD_ID } from '../lists/build-id';
import { COMPILED } from '../lists/compiled';
import { getSettings } from '../storage/settings';
import { loadRunnerIndex } from './scriptlets';
import {
  planNetwork,
  UPDATE_RULE_BASE,
  UPDATE_RULE_END,
  UpdateError,
  validateUpdate,
  verifySignedUpdate,
  type NetworkPlan,
  type UpdatePayload,
} from './updates-core';
import { UPDATE_KEY, UPDATE_RULES_KEY, type StoredUpdate } from './updates-data';

declare const __VELUM_UPDATE_URL__: string;
declare const __VELUM_UPDATE_KEY__: string;

/** Where update files are published (`<UPDATE_URL><buildId>.json`); empty when this build has none. */
export const UPDATE_URL: string = typeof __VELUM_UPDATE_URL__ === 'string' ? __VELUM_UPDATE_URL__ : '';
/** Raw Ed25519 public key (base64) update files must be signed with. */
export const UPDATE_PUBLIC_KEY: string = typeof __VELUM_UPDATE_KEY__ === 'string' ? __VELUM_UPDATE_KEY__ : '';

/** `storage.local`: outcome of the last check and of applying the update (`UpdateStatus`). */
export const UPDATE_STATUS_KEY = 'filterUpdateStatus';
const ALARM = 'velum-filter-updates';
/** As often as updates are published (`.github/workflows/filter-updates.yml`). */
export const CHECK_INTERVAL_MINUTES = 6 * 60;

export type UpdateOutcome =
  /** A newer update was verified and stored. */
  | 'updated'
  /** The update in effect is the latest. */
  | 'current'
  /** Nothing is published for this build (yet, or any more). */
  | 'unavailable'
  | 'error';

export interface UpdateStatus {
  /** Last check (ms epoch). */
  checkedAt?: number;
  outcome?: UpdateOutcome;
  /** What went wrong with the last check or with applying the update. */
  error?: string;
  /** The update in effect: when it was compiled and applied, and what it changes. */
  createdAt?: number;
  appliedAt?: number;
  lists?: number;
  rules?: number;
  disabled?: number;
  /** Enabled lists whose network changes did not fit the update budget. */
  skipped?: string[];
}

export interface UpdateMessage {
  type: 'updates:check';
}

const isUpdateMessage = (m: unknown): m is UpdateMessage => (m as Partial<UpdateMessage> | null)?.type === 'updates:check';

const RULESETS = new Set(COMPILED.lists.map((l) => l.rulesetId));
const TRUSTED = new Set(CATALOG.filter((l) => l.trusted).map(rulesetIdFor));
/** Ruleset ids in catalogue order: update budgets go to the most important lists first. */
const ORDER = CATALOG.map(rulesetIdFor).filter((id) => RULESETS.has(id));

export const getUpdateStatus = () => kv.get<UpdateStatus>(UPDATE_STATUS_KEY, {});

async function setStatus(patch: Partial<UpdateStatus>, replace = false): Promise<UpdateStatus> {
  const next = { ...(replace ? {} : await getUpdateStatus()), ...patch };
  for (const k of Object.keys(next) as (keyof UpdateStatus)[]) if (next[k] === undefined) delete next[k];
  await kv.set(UPDATE_STATUS_KEY, next);
  return next;
}

/** Whether this build can receive updates at all. */
export const updatesAvailable = () => !!(UPDATE_URL && UPDATE_PUBLIC_KEY && BUILD_ID);

/**
 * Downloads, verifies and stores the update for this build. Nothing is stored
 * unless the signature and every field check out.
 */
export async function checkForUpdates(): Promise<UpdateStatus> {
  const checkedAt = Date.now();
  if (!(await getSettings()).filterUpdates) return setStatus({ checkedAt, outcome: undefined, error: undefined });
  if (!updatesAvailable()) return setStatus({ checkedAt, outcome: 'unavailable', error: undefined });
  try {
    const res = await fetch(`${UPDATE_URL}${BUILD_ID}.json`, {
      credentials: 'omit',
      cache: 'no-cache',
      referrerPolicy: 'no-referrer',
    });
    if (res.status === 404) return setStatus({ checkedAt, outcome: 'unavailable', error: undefined });
    if (!res.ok) throw new Error(`The update server answered ${res.status}`);
    const payload = validateUpdate(await verifySignedUpdate(await res.text(), UPDATE_PUBLIC_KEY), {
      buildId: BUILD_ID,
      rulesets: RULESETS,
      trusted: TRUSTED,
      scriptletNames: new Set(Object.keys(await loadRunnerIndex())),
    });
    const stored = await kv.get<StoredUpdate | null>(UPDATE_KEY, null);
    const held = stored && stored.payload.buildId === BUILD_ID ? stored.payload : null;
    if (held && payload.createdAt <= held.createdAt) {
      // Never go back to an older file (a replayed or stale copy).
      return setStatus({ checkedAt, outcome: 'current', error: undefined });
    }
    // Applied by `syncEngine`, which watches this key.
    await kv.set<StoredUpdate>(UPDATE_KEY, { payload, receivedAt: checkedAt });
    return setStatus({ checkedAt, outcome: 'updated', error: undefined });
  } catch (err) {
    const message = err instanceof UpdateError ? err.message : `The update could not be downloaded (${(err as Error).message})`;
    return setStatus({ checkedAt, outcome: 'error', error: message });
  }
}

/**
 * The update to apply: the stored one if updates are on and it belongs to
 * this build. Anything else is dropped here (rollback on a new release or
 * when the user turned updates off).
 */
export async function currentUpdate(enabled: boolean): Promise<UpdatePayload | null> {
  const stored = await kv.get<StoredUpdate | null>(UPDATE_KEY, null);
  if (!stored) return null;
  if (enabled && stored.payload.buildId === BUILD_ID) return stored.payload;
  await browser.storage.local.remove(UPDATE_KEY);
  return null;
}

/**
 * The network changes of an update that apply with these rulesets enabled.
 * Switching single bundled rules off needs `updateStaticRules`; without it,
 * no network changes apply.
 */
export function networkPlan(enabledRulesets: readonly string[], update: UpdatePayload | null): NetworkPlan {
  const canDisable = typeof net().updateStaticRules === 'function';
  return planNetwork(canDisable ? update : null, ORDER.filter((id) => enabledRulesets.includes(id)));
}

const sameRules = (a: Browser.declarativeNetRequest.Rule[], b: Browser.declarativeNetRequest.Rule[]) =>
  a.length === b.length && JSON.stringify([...a].sort((x, y) => x.id - y.id)) === JSON.stringify([...b].sort((x, y) => x.id - y.id));

/**
 * Brings the update's network rules in line with the enabled rulesets:
 * dynamic rules for added and changed rules, bundled rules switched off where
 * they changed. If the browser rejects anything, every update rule is removed,
 * the bundled rules are switched back on and the update is dropped.
 */
export async function syncUpdateRules(enabledRulesets: readonly string[], update: UpdatePayload | null): Promise<void> {
  const canDisable = typeof net().updateStaticRules === 'function';
  const plan = networkPlan(enabledRulesets, update);
  try {
    await applyPlan(plan.rules as Browser.declarativeNetRequest.Rule[], plan.disabled, canDisable);
    await kv.set(UPDATE_RULES_KEY, plan.origins);
    if (update) {
      const before = await getUpdateStatus();
      await setStatus({
        createdAt: update.createdAt,
        appliedAt: before.createdAt === update.createdAt && before.appliedAt ? before.appliedAt : Date.now(),
        lists: Object.keys(update.lists).length,
        rules: plan.rules.length,
        disabled: Object.values(plan.disabled).reduce((n, ids) => n + ids.length, 0),
        skipped: plan.skipped.length ? plan.skipped : undefined,
      });
    } else {
      await setStatus({ createdAt: undefined, appliedAt: undefined, lists: undefined, rules: undefined, disabled: undefined, skipped: undefined });
    }
  } catch (err) {
    // Roll back: bundled rules only.
    await applyPlan([], {}, canDisable).catch(() => {});
    await kv.set(UPDATE_RULES_KEY, {});
    await browser.storage.local.remove(UPDATE_KEY);
    await setStatus({
      outcome: 'error',
      error: `The browser rejected the update (${(err as Error).message}); the bundled lists are in use`,
      createdAt: undefined,
      appliedAt: undefined,
      lists: undefined,
      rules: undefined,
      disabled: undefined,
      skipped: undefined,
    });
  }
}

async function applyPlan(
  rules: Browser.declarativeNetRequest.Rule[],
  disabled: Record<string, number[]>,
  canDisable: boolean,
): Promise<void> {
  const dnr = net();
  const current = (await dnr.getDynamicRules()).filter((r) => r.id >= UPDATE_RULE_BASE && r.id < UPDATE_RULE_END);
  if (!sameRules(current, rules)) {
    await dnr.updateDynamicRules({ removeRuleIds: current.map((r) => r.id), addRules: rules });
  }
  if (!canDisable) return;
  for (const rulesetId of RULESETS) {
    const want = disabled[rulesetId] ?? [];
    const have = await dnr.getDisabledRuleIds({ rulesetId });
    const wantSet = new Set(want);
    const haveSet = new Set(have);
    const enableRuleIds = have.filter((id) => !wantSet.has(id));
    const disableRuleIds = want.filter((id) => !haveSet.has(id));
    if (enableRuleIds.length || disableRuleIds.length) await dnr.updateStaticRules({ rulesetId, enableRuleIds, disableRuleIds });
  }
}

/** Keeps the regular check scheduled while updates are on. */
export async function scheduleUpdateChecks(enabled: boolean): Promise<void> {
  if (!enabled || !updatesAvailable()) {
    await browser.alarms.clear(ALARM);
    return;
  }
  // Chromium keeps alarms across versions of Velum: one with another interval is replaced.
  if ((await browser.alarms.get(ALARM))?.periodInMinutes === CHECK_INTERVAL_MINUTES) return;
  // The first check runs a few minutes after install or startup.
  await browser.alarms.create(ALARM, { delayInMinutes: 5, periodInMinutes: CHECK_INTERVAL_MINUTES });
}

/** Regular checks and “Check now” from the dashboard. `run` serialises with the engine sync. */
export function startFilterUpdates(run: (job: () => Promise<void>) => Promise<void>): void {
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM) void run(async () => void (await checkForUpdates()));
  });
  browser.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
    // Only Velum's own pages (the dashboard) may ask; content scripts run on web pages.
    if (!isUpdateMessage(msg) || sender.id !== browser.runtime.id || !sender.url?.startsWith(browser.runtime.getURL('/'))) return;
    let status: UpdateStatus = {};
    run(async () => {
      status = await checkForUpdates();
    }).then(
      () => sendResponse({ ok: true, status }),
      (err: Error) => sendResponse({ ok: false, error: err.message }),
    );
    return true;
  });
}
