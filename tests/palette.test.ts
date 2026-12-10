import { describe, expect, it } from 'vitest';
import { fold, highlight, isPaletteShortcut, matchItem, rank, terms, toRanges } from '../src/ui/palette';

const titles = (items: { item: { title: string } }[]) => items.map((r) => r.item.title);

describe('fold', () => {
  it('lowers case and drops accents, one character per character', () => {
    expect(fold('Café Ñandú')).toBe('cafe nandu');
    expect(fold('İstanbul')).toHaveLength('İstanbul'.length);
  });
});

describe('matchItem', () => {
  it('ranks the title start over a word start over the middle of a word', () => {
    const start = matchItem(['list'], { title: 'Lists of filters' })!;
    const word = matchItem(['list'], { title: 'Filter lists' })!;
    const inner = matchItem(['list'], { title: 'Blacklisted' })!;
    expect(start.score).toBeGreaterThan(word.score);
    expect(word.score).toBeGreaterThan(inner.score);
    expect(word.ranges).toEqual([[7, 11]]);
  });

  it('needs every term to match', () => {
    expect(matchItem(['clean', 'links'], { title: 'Clean links' })).not.toBeNull();
    expect(matchItem(['clean', 'cookies'], { title: 'Clean links' })).toBeNull();
  });

  it('matches keywords without highlighting them', () => {
    const m = matchItem(['utm'], { title: 'Clean links', keywords: ['utm_source', 'tracking parameters'] });
    expect(m).toEqual({ score: 45, ranges: [] });
  });

  it('prefers a title match over a keyword match', () => {
    const m = matchItem(['links'], { title: 'Clean links', keywords: ['links'] })!;
    expect(m.ranges).toEqual([[6, 11]]);
  });

  it('matches word starts and the runs after them', () => {
    expect(matchItem(['dpl'], { title: 'Default protection level' })!.ranges).toEqual([[0, 1], [8, 9], [19, 20]]);
    expect(matchItem(['defprot'], { title: 'Default protection level' })!.ranges).toEqual([[0, 3], [8, 12]]);
    expect(matchItem(['ldp'], { title: 'Default protection level' })).toBeNull();
  });

  it('does not match letters scattered inside words', () => {
    expect(matchItem(['clean'], { title: 'Default protection level: Balanced' })).toBeNull();
  });

  it('treats a capital after a lower-case letter as a word start', () => {
    const m = matchItem(['list'], { title: 'EasyList' })!;
    expect(m.score).toBe(80);
  });

  it('ignores accents in the query and the title', () => {
    expect(matchItem(terms('francais'), { title: 'Français' })?.ranges).toEqual([[0, 8]]);
    expect(matchItem(terms('Français'), { title: 'francais' })).not.toBeNull();
  });

  it('does not match single letters out of order', () => {
    expect(matchItem(['x'], { title: 'Overview' })).toBeNull();
  });
});

describe('rank', () => {
  const items = [
    { title: 'EasyList' },
    { title: 'Filter lists' },
    { title: 'Settings' },
    { title: 'Lists overview', boost: 0 },
  ];

  it('orders by score and keeps the given order on ties', () => {
    expect(titles(rank(items, 'list'))).toEqual(['Lists overview', 'EasyList', 'Filter lists']);
  });

  it('applies the boost', () => {
    const boosted = [...items, { title: 'My filters', boost: 200 }];
    expect(titles(rank(boosted, 'f'))[0]).toBe('My filters');
  });

  it('returns nothing for an empty query and respects the limit', () => {
    expect(rank(items, '   ')).toEqual([]);
    expect(rank(items, 'list', 1)).toHaveLength(1);
  });
});

describe('ranges and highlight', () => {
  it('merges adjacent indices', () => {
    expect(toRanges([4, 0, 1, 2, 2, 6])).toEqual([[0, 3], [4, 5], [6, 7]]);
  });

  it('splits text into plain and matched parts', () => {
    expect(highlight('Filter lists', [[0, 1], [7, 11]])).toEqual([
      { text: 'F', hit: true },
      { text: 'ilter ', hit: false },
      { text: 'list', hit: true },
      { text: 's', hit: false },
    ]);
    expect(highlight('Sites', [])).toEqual([{ text: 'Sites', hit: false }]);
  });
});

describe('isPaletteShortcut', () => {
  const key = (k: Partial<KeyboardEvent>) => ({ key: 'k', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...k });
  it('accepts Ctrl+K and ⌘K only', () => {
    expect(isPaletteShortcut(key({ ctrlKey: true }))).toBe(true);
    expect(isPaletteShortcut(key({ metaKey: true, key: 'K' }))).toBe(true);
    expect(isPaletteShortcut(key({}))).toBe(false);
    expect(isPaletteShortcut(key({ ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isPaletteShortcut(key({ ctrlKey: true, key: 'j' }))).toBe(false);
  });
});

describe('dashboard commands', async () => {
  const { buildCommands, siteSummary } = await import('../entrypoints/dashboard/commands');
  const { DEFAULT_SETTINGS } = await import('../src/storage/settings');
  const calls: unknown[][] = [];
  const act = {
    go: (r: string) => calls.push(['go', r]),
    saveSettings: (p: unknown) => calls.push(['save', p]),
    setList: (id: string, on: boolean) => calls.push(['list', id, on]),
    checkUpdates: () => calls.push(['check']),
  };
  const commands = buildCommands(
    {
      settings: { ...DEFAULT_SETTINGS, cleanLinks: false },
      lists: { easylist: false },
      sites: { 'b.example': { enabled: false }, 'a.example': { enabled: true, profile: 'strict', hide: ['.ad'] } },
      tabs: [{ tabId: 7, title: 'News', url: 'https://news.example/x', favIconUrl: null, requests: 3, blocked: 1, active: true }],
    },
    act,
  );
  const byId = (id: string) => commands.find((c) => c.id === id)!;

  it('shows switch states and flips them', () => {
    expect(byId('setting:cleanLinks').state).toBe('off');
    expect(byId('setting:gpc').state).toBe('on');
    byId('setting:cleanLinks').run();
    byId('list:easylist').run();
    expect(calls.splice(0)).toEqual([['save', { cleanLinks: true }], ['list', 'easylist', true]]);
  });

  it('marks the current choice and leaves it alone', () => {
    expect(byId('level:balanced').state).toBe('current');
    byId('level:balanced').run();
    byId('level:strict').run();
    expect(calls.splice(0)).toEqual([['save', { defaultProfile: 'strict' }]]);
  });

  it('opens sites and tabs at their entries', () => {
    expect(commands.filter((c) => c.group === 'sites').map((c) => c.title)).toEqual(['a.example', 'b.example']);
    byId('site:a.example').run();
    byId('tab:7').run();
    expect(calls.splice(0)).toEqual([['go', 'sites?host=a.example'], ['go', 'logger?tab=7']]);
    expect(byId('tab:7').keywords).toContain('news.example');
  });

  it('finds Settings-page names of lists and ranks pages first on a tie', () => {
    expect(rank(commands, 'hide cookie banners')[0]?.item.id).toBe('list:adguard-cookies');
    expect(rank(commands, 'sites')[0]?.item.id).toBe('go:sites');
  });

  it('flips site tweaks and finds list tweaks by their name', () => {
    expect(byId('tweak:youtube-shorts').state).toBe('off');
    expect(byId('tweak:youtube-shorts').title).toBe('YouTube: Hide Shorts');
    byId('tweak:youtube-shorts').run();
    expect(calls.splice(0)).toEqual([['save', { tweaks: ['youtube-shorts'] }]]);
    expect(commands.some((c) => c.id === 'tweak:newsletters')).toBe(false);
    expect(rank(commands, 'open in app banners')[0]?.item.id).toBe('list:adguard-mobile-app');
  });

  it('summarises a site', () => {
    expect(siteSummary({ enabled: true, profile: 'strict', hide: ['.ad', '.b'], allow: ['x.com'] })).toBe('Strict · exceptions · 2 hidden');
    expect(siteSummary({ enabled: false })).toBe('Paused');
  });
});
