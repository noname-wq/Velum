/**
 * “Fix this site”, background side: runs the flow planned by `fix-core.ts`.
 *
 * State lives in `storage.session` (`fix:<tabId>`), so the popup can close
 * while the user tries the page and pick up where it left off. Each test is
 * applied before the tab reloads: requests through a tab-scoped session rule,
 * element hiding, scriptlets and cookie-banner auto-reject by excluding the
 * site from them until the flow ends.
 */
import { browser } from 'wxt/browser';
import { setTestRules } from './dnr';
import { answer, collectSuspects, FIX_TABS_KEY, fixKey, isLevelOnly, isTesting, startFix, testPlan, type FixState } from './fix-core';
import type { TabLog } from './request-log-core';
import { getSite, updateSite } from '../storage/settings';
import { clearBreakage } from './breakage';

export type FixMessage =
  | { type: 'fix:start'; tabId: number }
  | { type: 'fix:answer'; tabId: number; works: boolean }
  /** Keep the found culprit off on the site. */
  | { type: 'fix:keep'; tabId: number }
  | { type: 'fix:cancel'; tabId: number };

export async function getFix(tabId: number): Promise<FixState | null> {
  const key = fixKey(tabId);
  return ((await browser.storage.session.get(key))[key] as FixState | undefined) ?? null;
}

const runningFixes = async () => ((await browser.storage.session.get(FIX_TABS_KEY))[FIX_TABS_KEY] as number[] | undefined) ?? [];

/**
 * Sites whose element hiding, scriptlets or auto-reject are off for a running
 * test. Runs for every frame that loads: it must not read the whole
 * `storage.session`, which holds the request log of every tab.
 */
export async function testExclusions(): Promise<{ cosmetics: string[]; scriptlets: string[]; autoReject: string[] }> {
  const out = { cosmetics: [] as string[], scriptlets: [] as string[], autoReject: [] as string[] };
  const tabs = await runningFixes();
  if (!tabs.length) return out;
  const states = Object.values(await browser.storage.session.get(tabs.map(fixKey))) as FixState[];
  for (const state of states) {
    const plan = testPlan(state);
    const { host } = state;
    if (plan.cosmetics) out.cosmetics.push(host);
    if (plan.scriptlets) out.scriptlets.push(host);
    if (plan.autoReject) out.autoReject.push(host);
  }
  return out;
}

function hostnameOf(url: string | undefined): string | null {
  try {
    const u = new URL(url ?? '');
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname : null;
  } catch {
    return null;
  }
}

/**
 * Wires the message handlers. `syncContentScripts` must resolve once element
 * hiding and scriptlet registrations reflect `testExclusions()`. `namedLog` reads
 * a tab's request log with its rules (passed in: pages import this module too).
 */
export function startFixFlow(syncContentScripts: () => Promise<void>, namedLog: (tabId: number) => Promise<TabLog | null>): void {
  // Flows of several tabs share the list of running ones: save one at a time.
  let saves: Promise<void> = Promise.resolve();
  function save(state: FixState | null, tabId: number): Promise<void> {
    const job = saves.then(async () => {
      const others = (await runningFixes()).filter((id) => id !== tabId);
      if (state) await browser.storage.session.set({ [fixKey(tabId)]: state, [FIX_TABS_KEY]: [...others, tabId] });
      else {
        await browser.storage.session.set({ [FIX_TABS_KEY]: others });
        await browser.storage.session.remove(fixKey(tabId));
      }
    });
    saves = job.catch(() => {});
    return job;
  }

  /** Applies the state's test to the browser, then reloads the tab when asked. */
  async function apply(state: FixState | null, tabId: number, reload: boolean) {
    await save(state, tabId);
    const plan = state ? testPlan(state) : null;
    await setTestRules(tabId, plan && (plan.all || plan.hosts.length) ? plan : null);
    await syncContentScripts();
    // The flow's own reloads are no sign of a broken page.
    await clearBreakage(tabId);
    if (reload) await browser.tabs.reload(tabId).catch(() => {});
  }

  async function handle(msg: FixMessage): Promise<FixState | null> {
    const { tabId } = msg;
    switch (msg.type) {
      case 'fix:start': {
        const tab = await browser.tabs.get(tabId);
        const host = hostnameOf(tab.url);
        if (!host) return null;
        const state = startFix(tabId, host, collectSuspects(await namedLog(tabId)));
        await apply(state, tabId, true);
        return state;
      }
      case 'fix:answer': {
        const current = await getFix(tabId);
        if (!current || !isTesting(current)) return current;
        // When the flow ends without a culprit (not Velum, or no single cause),
        // the plan switches nothing off and the reload restores full protection.
        const state = answer(current, msg.works);
        await apply(state, tabId, true);
        return state;
      }
      case 'fix:keep': {
        const current = await getFix(tabId);
        if (current?.phase !== 'found' || current.culprit === undefined) return current;
        const suspect = current.suspects[current.culprit]!;
        const site = await getSite(current.host);
        if (suspect.kind === 'requests' && isLevelOnly(suspect)) {
          // Blocked only by the protection level: lift the level block, the lists still apply.
          await updateSite(current.host, { levelAllow: [...new Set([...(site.levelAllow ?? []), suspect.host])].sort() });
        } else if (suspect.kind === 'requests') {
          await updateSite(current.host, { allow: [...new Set([...(site.allow ?? []), suspect.host])].sort() });
        } else {
          await updateSite(current.host, { [suspect.kind]: false });
        }
        // The page already runs without the culprit; no reload needed.
        await apply(null, tabId, false);
        return null;
      }
      case 'fix:cancel': {
        const had = await getFix(tabId);
        await apply(null, tabId, had !== null && (isTesting(had) || had.phase === 'found'));
        return null;
      }
    }
  }

  browser.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse) => {
    const m = msg as Partial<FixMessage> | null;
    if (!m || typeof m.type !== 'string' || !m.type.startsWith('fix:') || typeof m.tabId !== 'number') return;
    handle(m as FixMessage).then(
      (state) => sendResponse({ ok: true, state }),
      (err: unknown) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
    );
    return true;
  });

  browser.tabs.onRemoved.addListener((tabId) => {
    void getFix(tabId).then(async (state) => {
      if (!state) return;
      await save(null, tabId);
      await setTestRules(tabId, null);
      await syncContentScripts();
    });
  });
}
