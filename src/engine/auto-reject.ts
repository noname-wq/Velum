/**
 * Cookie banners: automatic “reject all”, background side.
 *
 * Consent-platform rules come from DuckDuckGo Autoconsent (MPL-2.0), bundled
 * with the extension at build time (`autoconsent/rules.json`, copied by
 * `wxt.config.ts`); nothing is fetched from the network. On each navigation
 * commit in a site where auto-reject is on, the background picks the rules that
 * can apply to the frame (generic ones plus those whose URL pattern matches)
 * and injects the small content script `auto-reject.js` with them. Subframes
 * get the script only when a frame rule matches their URL.
 *
 * Reject first, then hide: in a frame where auto-reject runs, the background
 * holds back the site-specific hiding of the cookie-notice lists (which often
 * targets the consent platform's own banner, and a hidden banner cannot be
 * answered) until the content script reports that it has settled.
 *
 * A few rules call a consent platform's own API in the page (for example
 * `Didomi.setUserDisagreeToAll()`). Those steps run only predefined functions
 * that ship with the library, chosen by id; code in strings is never run.
 */
import { browser } from 'wxt/browser';
import { evalSnippets, filterCompactRules, type Config, type IndexedCMPRuleset } from '@duckduckgo/autoconsent';
import { injectionTarget, type FrameTarget } from './cosmetic';

/** Where the bundled rules are served from inside the extension. */
export const RULES_PATH = '/autoconsent/rules.json';

/** Always reject; never accept. Heuristic detection only ever clicks a “reject” button. */
export const AUTO_REJECT_CONFIG: Partial<Config> = {
  enabled: true,
  autoAction: 'optOut',
  enablePrehide: true,
  enableCosmeticRules: true,
  enableGeneratedRules: true,
  enableHeuristicDetection: true,
  heuristicMode: 'reject',
  detectRetries: 20,
  prehideTimeout: 2000,
  isMainWorld: false,
  logs: { lifecycle: false, rulesteps: false, detectionsteps: false, evals: false, errors: false, messages: false, waits: false },
};

export type CompactRules = ReturnType<typeof filterCompactRules>;
export type SnippetId = keyof typeof evalSnippets;

/** Messages from the content script. */
export type AutoRejectMessage =
  /** Run the predefined page snippet `snippetId` in the frame's main world. */
  | { type: 'autoReject:eval'; snippetId: string }
  /** Auto-reject is done with the frame. */
  | { type: 'autoReject:settled' };

let rulesPromise: Promise<IndexedCMPRuleset | null> | null = null;

function loadRules(): Promise<IndexedCMPRuleset | null> {
  rulesPromise ??= fetch(browser.runtime.getURL(RULES_PATH as '/'))
    .then((r) => r.json() as Promise<IndexedCMPRuleset>)
    .catch((err: unknown) => {
      console.error('[velum] auto-reject rules', err);
      rulesPromise = null;
      return null;
    });
  return rulesPromise;
}

/** Sourcepoint's consent frames are handled by a rule written in code, not in the JSON rules. */
function isSourcepointFrame(url: URL): boolean {
  if (url.hostname === 'ccpa-notice.sp-prod.net' || url.hostname === 'ccpa-pm.sp-prod.net') return true;
  const paths = ['/index.html', '/privacy-manager/index.html', '/ccpa_pm/index.html', '/us_pm/index.html'];
  const params = ['message_id', 'requestUUID', 'consentUUID'];
  return paths.includes(url.pathname) && params.some((p) => url.searchParams.has(p));
}

/** Field of a compact rule that holds its URL pattern; empty in rules for any address. */
const URL_PATTERN = 3;

/**
 * Rules for a frame, or null when nothing can run there. The main frame always
 * gets the generic rules (and heuristic detection); a subframe only runs when a
 * frame rule matches its URL. Frame rules for any address do not count: with
 * them the script would run in every frame of every page, ads included.
 */
export function rulesForFrame(rules: IndexedCMPRuleset, url: string, mainFrame: boolean): CompactRules | null {
  const filtered = filterCompactRules(rules, { url, mainFrame });
  if (mainFrame || filtered.r.some((rule) => rule[URL_PATTERN])) return filtered;
  try {
    return isSourcepointFrame(new URL(url)) ? filtered : null;
  } catch {
    return null;
  }
}

/** Whether `id` names one of the library's predefined page snippets. */
export const isSnippetId = (id: unknown): id is SnippetId =>
  typeof id === 'string' && Object.prototype.hasOwnProperty.call(evalSnippets, id);

/**
 * Rules for a committed frame, or null when auto-reject has nothing to do
 * there. The caller checks that the site is in scope.
 */
export async function autoRejectRules(url: string, mainFrame: boolean): Promise<CompactRules | null> {
  const rules = await loadRules();
  return rules ? rulesForFrame(rules, url, mainFrame) : null;
}

/** Injects auto-reject with the rules from `autoRejectRules` into a committed frame. */
export async function injectAutoReject(frame: FrameTarget, ruleset: CompactRules): Promise<void> {
  const target = injectionTarget(frame);
  try {
    await browser.scripting.executeScript({ target, files: ['/auto-reject.js'], injectImmediately: true });
    await browser.scripting.executeScript({
      target,
      injectImmediately: true,
      args: [AUTO_REJECT_CONFIG, ruleset],
      func: (config: Partial<Config>, compact: CompactRules) =>
        (globalThis as { __velumAutoReject?: (c: Partial<Config>, r: CompactRules) => void }).__velumAutoReject?.(config, compact),
    });
  } catch {
    /* frame gone or restricted page */
  }
}

/**
 * Loads the rules, runs the predefined page snippets that some consent-platform
 * rules ask for, and calls `onSettled` once auto-reject is done with a frame
 * (answered the banner, found none, or gave up), so the hiding it held back can
 * be applied.
 */
export function startAutoReject(onSettled: (frame: FrameTarget, url: string) => void): void {
  // Warm the rules so the first page after the worker starts is not held up.
  void loadRules();
  browser.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
    const m = msg as Partial<AutoRejectMessage> | null;
    if (m?.type !== 'autoReject:eval' && m?.type !== 'autoReject:settled') return;
    const tabId = sender.tab?.id;
    if (tabId === undefined) return;
    const frame: FrameTarget = { tabId, frameId: sender.frameId ?? 0, documentId: sender.documentId };
    if (m.type === 'autoReject:settled') {
      if (sender.url) onSettled(frame, sender.url);
      return;
    }
    const snippetId = (m as { snippetId?: unknown }).snippetId;
    if (!isSnippetId(snippetId)) {
      sendResponse(false);
      return;
    }
    browser.scripting
      .executeScript({
        target: injectionTarget(frame),
        world: 'MAIN',
        injectImmediately: true,
        func: evalSnippets[snippetId] as () => unknown,
      })
      .then(
        ([res]) => sendResponse(Boolean(res?.result)),
        () => sendResponse(false),
      );
    return true;
  });
}
