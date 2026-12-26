import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { filterCompactRules, type IndexedCMPRuleset } from '@duckduckgo/autoconsent';
import { AUTO_REJECT_CONFIG, isSnippetId, rulesForFrame } from '../src/engine/auto-reject';
import { autoRejectScope, type SiteSettings } from '../src/storage/settings';
import { inScope } from '../src/engine/host-patterns';

const require = createRequire(import.meta.url);
const RULES = JSON.parse(
  readFileSync(require.resolve('@duckduckgo/autoconsent/rules/compact-rules.json'), 'utf8'),
) as IndexedCMPRuleset;
const INDEX = JSON.parse(
  readFileSync(require.resolve('@duckduckgo/autoconsent/rules/compact-rules.json').replace(/compact-rules\.json$/, 'rule-index.json'), 'utf8'),
) as { name: string }[];

/** Rule names in a compact ruleset (field 1 of each rule). */
const names = (r: { r: unknown[][] }) => r.r.map((rule) => rule[1] as string);

describe('cookie auto-reject rules', () => {
  it('covers the big consent platforms', () => {
    const all = new Set(INDEX.map((r) => r.name));
    for (const cmp of ['Onetrust', 'Cybotcookiebot', 'didomi', 'quantcast', 'usercentrics-api', 'sourcepoint-top', 'Sourcepoint-frame', 'TrustArc-top']) {
      expect(all.has(cmp), cmp).toBe(true);
    }
  });

  it('gives the main frame generic rules plus the rules for its site', () => {
    const generic = rulesForFrame(RULES, 'https://unknown.example/', true)!;
    expect(generic.r.length).toBe(RULES.index.genericRuleRange[1] - RULES.index.genericRuleRange[0]);
    expect(names(generic)).toContain('didomi');
    expect(names(generic)).not.toContain('bmedonline.es');
    expect(names(rulesForFrame(RULES, 'https://www.bmedonline.es/', true)!)).toContain('bmedonline.es');
  });

  it('runs in a subframe only when a frame rule matches it', () => {
    expect(rulesForFrame(RULES, 'https://ads.example/frame.html', false)).toBeNull();
    expect(names(rulesForFrame(RULES, 'https://consent.pdf24.org/banner', false)!)).toContain('pdf24');
    // The library has a frame rule for any address; alone it starts nothing.
    expect(names(filterCompactRules(RULES, { url: 'https://ads.example/frame.html', mainFrame: false }))).toEqual(['consentmanager-ncmp']);
    // Sourcepoint frames are handled by a rule written in code.
    expect(rulesForFrame(RULES, 'https://cdn.privacy-mgmt.com/index.html?message_id=1', false)).not.toBeNull();
  });

  it('only runs predefined page snippets, chosen by id', () => {
    expect(isSnippetId('EVAL_DIDOMI_OPT_OUT')).toBe(true);
    expect(isSnippetId('window.alert(1)')).toBe(false);
    expect(isSnippetId('toString')).toBe(false);
    expect(isSnippetId(undefined)).toBe(false);
  });

  it('always rejects and never accepts', () => {
    expect(AUTO_REJECT_CONFIG.autoAction).toBe('optOut');
    expect(AUTO_REJECT_CONFIG.heuristicMode).toBe('reject');
  });
});

describe('cookie auto-reject scope', () => {
  const sites: Record<string, SiteSettings> = {
    'paused.com': { enabled: false },
    'off.com': { enabled: true, autoReject: false },
    'relaxed.com': { enabled: true, profile: 'relaxed' },
    'strict.com': { enabled: true, profile: 'strict' },
  };

  it('leaves paused, Relaxed and switched-off sites alone', () => {
    const scope = autoRejectScope(sites, { autoReject: true, defaultProfile: 'balanced' }, ['testing.com']);
    expect(scope).toEqual({ all: true, hosts: ['off.com', 'paused.com', 'relaxed.com', 'testing.com'] });
    expect(inScope('www.news.com', scope)).toBe(true);
    expect(inScope('strict.com', scope)).toBe(true);
    for (const host of ['paused.com', 'sub.off.com', 'relaxed.com', 'testing.com']) expect(inScope(host, scope)).toBe(false);
  });

  it('runs nowhere when switched off, and only on stricter sites when Relaxed is the default', () => {
    expect(autoRejectScope(sites, { autoReject: false, defaultProfile: 'balanced' })).toEqual({ all: false, hosts: [] });
    expect(autoRejectScope(sites, { autoReject: true, defaultProfile: 'relaxed' })).toEqual({ all: false, hosts: ['strict.com'] });
  });
});
