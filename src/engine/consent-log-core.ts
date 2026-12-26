/**
 * Cookie banners in the request log, pure part: what auto-reject did with the
 * banners of a page.
 *
 * Unlike hiding and scriptlets, an answered banner cannot be worked out
 * afterwards, so the content script reports it as it happens and the background
 * keeps it per tab (`consent:<tabId>` in `storage.session`) until the tab moves
 * to another page or closes. Never persisted or sent anywhere.
 */
import type { ContentScriptMessage } from '@duckduckgo/autoconsent';

export type ConsentOutcome =
  /** A consent platform is on the page, but it showed no banner (for example, the choice was made earlier). */
  | 'present'
  /** A banner is open and being answered. */
  | 'answering'
  /** One step of a banner is answered; the rest is up to another step or frame. */
  | 'passed'
  /** The banner was answered with “reject all”. */
  | 'rejected'
  /** The banner was only hidden or closed: no choice was given to the site. */
  | 'hidden'
  /** The banner could not be answered. */
  | 'failed';

export interface ConsentHit {
  /** Name of the auto-reject rule, usually the consent platform's. */
  cmp: string;
  outcome: ConsentOutcome;
  frameId: number;
  /** Host of the frame. */
  host: string;
}

/** The stored state of a tab's page. */
export interface ConsentState {
  hits: ConsentHit[];
}

/** Cookie banners of a page, as the request log shows them. */
export interface PageConsent {
  /** Auto-reject runs on the page's site. */
  on: boolean;
  hits: ConsentHit[];
}

/** Content script → background. */
export interface ConsentMessage {
  type: 'autoReject:banner';
  cmp: string;
  outcome: ConsentOutcome;
}

/** Order of the outcomes: a banner never goes back to an earlier one. */
const RANK: Record<ConsentOutcome, number> = { present: 0, answering: 1, passed: 2, failed: 3, hidden: 3, rejected: 3 };

const MAX_NAME = 100;
/** Most banners kept per page. */
export const MAX_HITS = 20;

export const consentKey = (tabId: number) => `consent:${tabId}`;
export const isConsentKey = (key: string) => key.startsWith('consent:');

/**
 * What a message of the auto-reject library says about a banner, or null.
 * `optOutResult` alone is not a rejection: a rule may answer only one step, and
 * a cosmetic rule only hides. `autoconsentDone`, sent right after, tells.
 */
export function consentEvent(msg: ContentScriptMessage): ConsentMessage | null {
  const event = (cmp: string, outcome: ConsentOutcome): ConsentMessage => ({ type: 'autoReject:banner', cmp, outcome });
  switch (msg.type) {
    case 'cmpDetected':
      return event(msg.cmp, 'present');
    case 'popupFound':
      return event(msg.cmp, 'answering');
    case 'optOutResult':
      return event(msg.cmp, msg.result ? 'passed' : 'failed');
    case 'autoconsentDone':
      return event(msg.cmp, msg.isCosmetic ? 'hidden' : 'rejected');
    default:
      return null;
  }
}

export function isConsentMessage(msg: unknown): msg is ConsentMessage {
  const m = msg as Partial<ConsentMessage> | null;
  return (
    m?.type === 'autoReject:banner' &&
    typeof m.cmp === 'string' &&
    m.cmp.length > 0 &&
    m.cmp.length <= MAX_NAME &&
    typeof m.outcome === 'string' &&
    Object.hasOwn(RANK, m.outcome)
  );
}

/** Adds what happened to a banner; the same state when it says nothing new. */
export function recordConsent(state: ConsentState, hit: ConsentHit): ConsentState {
  const sameFrame = (h: ConsentHit) => h.frameId === hit.frameId && h.host === hit.host;
  const held = state.hits.find((h) => sameFrame(h) && h.cmp === hit.cmp);
  if (held ? RANK[hit.outcome] <= RANK[held.outcome] : state.hits.length >= MAX_HITS) return state;
  // The library answers only the first banner it finds in a frame; it never gets to the others.
  if (hit.outcome === 'answering' && state.hits.some((h) => sameFrame(h) && RANK[h.outcome] > 0)) return state;
  return { ...state, hits: held ? state.hits.map((h) => (h === held ? hit : h)) : [...state.hits, hit] };
}

/**
 * The banners worth showing: platforms without a banner only when no banner was
 * found, and finished first steps only while nothing has finished the banner.
 */
export function shownConsent(hits: ConsentHit[]): ConsentHit[] {
  const best = Math.max(...hits.map((h) => RANK[h.outcome]));
  return hits.filter((h) => RANK[h.outcome] === best || (RANK[h.outcome] > 0 && h.outcome !== 'passed'));
}

/** Names of common platforms, whose rules are named otherwise. */
const PLATFORMS: Record<string, string> = {
  onetrust: 'OneTrust',
  cybotcookiebot: 'Cookiebot',
  didomi: 'Didomi',
  quantcast: 'Quantcast Choice',
  trustarc: 'TrustArc',
  sourcepoint: 'Sourcepoint',
  usercentrics: 'Usercentrics',
};

/**
 * What answered a banner: a known platform or rule by name, a rule made for the
 * site (`auto_…`), or recognition by the banner's text (`HEURISTIC-…`).
 */
export function consentSource(cmp: string): { kind: 'named'; name: string } | { kind: 'site' } | { kind: 'text' } {
  if (/^HEURISTIC(-|$)/.test(cmp)) return { kind: 'text' };
  if (cmp.startsWith('auto_')) return { kind: 'site' };
  return { kind: 'named', name: PLATFORMS[cmp.toLowerCase().replace(/-(top|frame|api|tcf)$/, '')] ?? cmp };
}
