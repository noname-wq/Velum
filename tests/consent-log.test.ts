import { describe, expect, it } from 'vitest';
import type { ContentScriptMessage } from '@duckduckgo/autoconsent';
import {
  consentEvent,
  consentSource,
  isConsentMessage,
  MAX_HITS,
  recordConsent,
  shownConsent,
  type ConsentHit,
  type ConsentState,
} from '../src/engine/consent-log-core';

const url = 'https://shop.example/';
const found = (cmp: string): ContentScriptMessage => ({ type: 'cmpDetected', cmp, url });
const popup = (cmp: string): ContentScriptMessage => ({ type: 'popupFound', cmp, url });
const result = (cmp: string, ok: boolean): ContentScriptMessage => ({ type: 'optOutResult', cmp, result: ok, scheduleSelfTest: false, url });
const done = (cmp: string, isCosmetic = false): ContentScriptMessage => ({ type: 'autoconsentDone', cmp, isCosmetic, url, duration: 10, totalClicks: 1 });

/** The banners after the library's messages, each from a frame (0 unless given). */
function after(...msgs: (ContentScriptMessage | [number, ContentScriptMessage])[]): ConsentHit[] {
  let state: ConsentState = { hits: [] };
  for (const m of msgs) {
    const [frameId, msg] = Array.isArray(m) ? m : [0, m];
    const e = consentEvent(msg);
    if (e) state = recordConsent(state, { cmp: e.cmp, outcome: e.outcome, frameId, host: 'shop.example' });
  }
  return state.hits;
}
const outcomes = (hits: ConsentHit[]) => hits.map((h) => `${h.cmp}:${h.outcome}`);

describe('cookie banners in the request log', () => {
  it('calls a banner rejected only once the library is done with it', () => {
    expect(outcomes(after(found('Onetrust')))).toEqual(['Onetrust:present']);
    expect(outcomes(after(found('Onetrust'), popup('Onetrust')))).toEqual(['Onetrust:answering']);
    expect(outcomes(after(found('Onetrust'), popup('Onetrust'), result('Onetrust', true)))).toEqual(['Onetrust:passed']);
    expect(outcomes(after(found('Onetrust'), popup('Onetrust'), result('Onetrust', true), done('Onetrust')))).toEqual(['Onetrust:rejected']);
  });

  it('tells hiding and failure from a rejection', () => {
    expect(outcomes(after(popup('bar'), result('bar', true), done('bar', true)))).toEqual(['bar:hidden']);
    expect(outcomes(after(popup('bar'), result('bar', false)))).toEqual(['bar:failed']);
  });

  it('never goes back, and leaves later banners of an answered frame alone', () => {
    const hits = after(found('a'), found('b'), popup('a'), result('a', true), done('a'), popup('a'), popup('b'));
    expect(outcomes(hits)).toEqual(['a:rejected', 'b:present']);
    expect(outcomes(shownConsent(hits))).toEqual(['a:rejected']);
  });

  it('lets another frame finish a first step', () => {
    const first = [popup('top'), result('top', true)];
    expect(outcomes(shownConsent(after(...first)))).toEqual(['top:passed']);
    expect(outcomes(shownConsent(after(...first, [4, popup('frame')], [4, result('frame', true)], [4, done('frame')])))).toEqual(['frame:rejected']);
  });

  it('shows platforms without a banner only when there was no banner', () => {
    expect(shownConsent([])).toEqual([]);
    expect(outcomes(shownConsent(after(found('a'))))).toEqual(['a:present']);
    expect(outcomes(shownConsent(after(found('a'), found('b'), popup('b'))))).toEqual(['b:answering']);
  });

  it('keeps a bounded number of banners', () => {
    expect(after(...Array.from({ length: MAX_HITS + 5 }, (_, i) => found(`cmp${i}`)))).toHaveLength(MAX_HITS);
  });

  it('checks messages', () => {
    const ok = { type: 'autoReject:banner', cmp: 'Onetrust', outcome: 'rejected' };
    expect(isConsentMessage(ok)).toBe(true);
    for (const bad of [null, {}, { ...ok, type: 'autoReject:settled' }, { ...ok, cmp: '' }, { ...ok, cmp: 'x'.repeat(101) }, { ...ok, cmp: 1 }, { ...ok, outcome: 'toString' }])
      expect(isConsentMessage(bad)).toBe(false);
  });

  it('names common platforms, site rules and banners recognised by their text', () => {
    expect(consentSource('Onetrust')).toEqual({ kind: 'named', name: 'OneTrust' });
    expect(consentSource('Sourcepoint-frame')).toEqual({ kind: 'named', name: 'Sourcepoint' });
    expect(consentSource('Klaro')).toEqual({ kind: 'named', name: 'Klaro' });
    expect(consentSource('auto_AU_cam.start.canon_3x5')).toEqual({ kind: 'site' });
    expect(consentSource('HEURISTIC-REJECT')).toEqual({ kind: 'text' });
  });
});
