import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isSupportedProcedural, isValidSelector } from '../scripts/lib/split';
import { CATALOG } from '@/src/lists/catalog';
import {
  activeTweaks,
  isTweakRuleset,
  TWEAK_GROUPS,
  tweakGroupsFor,
  tweakOf,
  tweakOn,
  tweakRulesetId,
  TWEAKS,
  withTweak,
} from '@/src/lists/tweaks';
import { compileTweaks, tweakSources } from '@/src/engine/tweaks-core';
import { userScriptletCalls, userSiteSelectors, userView } from '@/src/engine/user-filters-core';
import { validateSnapshot } from '@/src/storage/backup-core';
import { DEFAULT_SETTINGS } from '@/src/storage/settings';

const runnerNames = (): Set<string> => {
  const index = JSON.parse(readFileSync(new URL('../public/scriptlets/lib/index.json', import.meta.url), 'utf8')) as Record<string, string>;
  return new Set(Object.keys(index));
};

const compile = () => compileTweaks({ checks: { isValidSelector, isSupportedProcedural }, scriptletNames: runnerNames() });

describe('the tweak catalogue', () => {
  it('has unique ids, known groups and exactly one way of working per tweak', () => {
    const ids = TWEAKS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const t of TWEAKS) {
      expect(t.id).toMatch(/^[a-z0-9-]+$/);
      expect(TWEAK_GROUPS.some((g) => g.id === t.group)).toBe(true);
      expect([t.filters, t.list, t.script].filter(Boolean)).toHaveLength(1);
      if (t.list) expect(CATALOG.some((l) => l.id === t.list)).toBe(true);
    }
  });

  it('keeps site tweaks on their own sites', () => {
    for (const t of TWEAKS.filter((t) => t.filters)) {
      const hosts = TWEAK_GROUPS.find((g) => g.id === t.group)!.hosts;
      for (const line of t.filters!.split('\n')) {
        const domains = line.split(/#[@?$%]?#/)[0]!;
        if (!hosts.length) {
          expect(domains, `${t.id}: ${line}`).toBe('');
          continue;
        }
        for (const d of domains.split(',')) expect(hosts, `${t.id}: ${line}`).toContain(d);
      }
    }
  });

  it('compiles every filter tweak without problems or network filters', () => {
    const { data, problems } = compile();
    expect(problems).toEqual([]);
    for (const t of TWEAKS.filter((t) => t.filters)) {
      const d = data[t.id]!;
      expect(d.network).toEqual([]);
      expect(d.filters).toBe(t.filters!.split('\n').length);
      expect(d.compiledAt).toBe(0);
    }
  });

  it('reports a network filter or an unknown scriptlet as a problem', () => {
    const { problems } = compileTweaks(
      { checks: { isValidSelector, isSupportedProcedural }, scriptletNames: runnerNames() },
      [{ id: 'bad', group: 'annoyances', title: '', description: '', filters: '||ads.example^\n##+js(no-such-scriptlet)' }],
    );
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain('network filters are not supported');
  });
});

describe('tweaks that are on', () => {
  const { data } = compile();

  it('become sources named after the tweak, and only filter tweaks do', () => {
    const sources = tweakSources(['youtube-shorts', 'autoplay', 'newsletters', 'unknown'], data);
    expect(sources.map((s) => s.rulesetId)).toEqual([tweakRulesetId('youtube-shorts')]);
    expect(isTweakRuleset(sources[0]!.rulesetId)).toBe(true);
    expect(tweakOf(sources[0]!.rulesetId)?.title).toBe('Hide Shorts');
  });

  it('hide elements only on their sites', () => {
    const view = userView(tweakSources(['youtube-shorts'], data));
    const onYoutube = userSiteSelectors(view, 'www.youtube.com', 'specific');
    expect(onYoutube.length).toBeGreaterThan(0);
    expect(onYoutube.every((s) => s.rulesetId === 'tweak-youtube-shorts')).toBe(true);
    expect(userSiteSelectors(view, 'm.youtube.com', 'specific').length).toBe(onYoutube.length);
    expect(userSiteSelectors(view, 'example.com', 'specific')).toEqual([]);
  });

  it('run the notification scriptlets on every site', () => {
    const view = userView(tweakSources(['push-prompts'], data));
    const calls = userScriptletCalls(view, 'news.example.org');
    expect(calls.map((c) => c.call[0])).toEqual(['ubo-set-constant', 'ubo-set-constant']);
    expect(calls.every((c) => c.host === null)).toBe(true);
  });
});

describe('switching tweaks', () => {
  it('keeps known filter and script tweaks in catalogue order', () => {
    expect(withTweak([], 'autoplay', true)).toEqual(['autoplay']);
    expect(withTweak(['autoplay'], 'youtube-shorts', true)).toEqual(['autoplay', 'youtube-shorts']);
    expect(withTweak(['autoplay', 'youtube-shorts'], 'autoplay', false)).toEqual(['youtube-shorts']);
    expect(withTweak(['gone'], 'newsletters', true)).toEqual([]);
  });

  it('reads list tweaks from their list', () => {
    const newsletters = TWEAKS.find((t) => t.id === 'newsletters')!;
    expect(tweakOn(newsletters, [], (id) => id === 'adguard-popups')).toBe(true);
    expect(tweakOn(newsletters, ['newsletters'], () => false)).toBe(false);
    expect(activeTweaks(['newsletters', 'autoplay']).map((t) => t.id)).toEqual(['autoplay']);
  });

  it('finds the site groups for a page', () => {
    expect(tweakGroupsFor('www.youtube.com').map((g) => g.id)).toEqual(['youtube']);
    expect(tweakGroupsFor('twitter.com').map((g) => g.id)).toEqual(['x']);
    expect(tweakGroupsFor('notyoutube.com')).toEqual([]);
    expect(tweakGroupsFor('example.com')).toEqual([]);
  });
});

describe('tweaks in backups', () => {
  const snapshot = (tweaks: unknown) => ({
    settings: { ...DEFAULT_SETTINGS, tweaks },
    sites: {},
    lists: {},
    userFilters: { enabled: true, text: '', subscriptions: [] },
  });

  it('keeps known tweaks and drops those of a newer version', () => {
    expect(validateSnapshot(snapshot(['autoplay', 'from-the-future'])).settings.tweaks).toEqual(['autoplay']);
  });

  it('rejects a malformed list', () => {
    expect(() => validateSnapshot(snapshot('autoplay'))).toThrow(/tweaks/);
    expect(() => validateSnapshot(snapshot([1]))).toThrow(/tweaks/);
  });
});

describe('stopping autoplay', async () => {
  const { GESTURE_WINDOW_MS, mayPlay } = await import('@/src/engine/autoplay-core');
  const ctx = { activation: undefined, lastGesture: Number.NEGATIVE_INFINITY, now: 10_000, startedByUser: false };

  it('pauses media the page starts on its own', () => {
    expect(mayPlay(ctx)).toBe(false);
    expect(mayPlay({ ...ctx, activation: false, lastGesture: 10_000 - GESTURE_WINDOW_MS - 1 })).toBe(false);
  });

  it('lets media play right after a click or key press, and from then on', () => {
    expect(mayPlay({ ...ctx, activation: true })).toBe(true);
    expect(mayPlay({ ...ctx, lastGesture: 9_000 })).toBe(true);
    expect(mayPlay({ ...ctx, startedByUser: true })).toBe(true);
  });
});
