/**
 * Site tweaks, background side. Filter tweaks need nothing here: they are
 * sources of the user's-filters view (`activeUserView`) and are injected with
 * it. Script tweaks are content scripts bundled with Velum, registered while
 * they are on, wherever scriptlets run (`pageScopes`).
 */
import { browser } from 'wxt/browser';
import { activeTweaks, type TweakScript } from '../lists/tweaks';
import type { HostScope } from '../storage/settings';
import { excludePatterns, hostMatchPatterns } from './host-patterns';

const scriptId = (script: TweakScript) => `velum-tweak-${script}`;

/** Every script tweak, so ones switched off are unregistered. */
const SCRIPTS: readonly TweakScript[] = ['autoplay'];

export async function syncTweakScripts(enabledTweaks: readonly string[], scope: HostScope): Promise<void> {
  const on = new Set(activeTweaks(enabledTweaks).flatMap((t) => (t.script ? [t.script] : [])));
  const matches = scope.all ? ['http://*/*', 'https://*/*'] : hostMatchPatterns(scope.hosts);
  const exclude = scope.all ? excludePatterns(scope.hosts) : [];
  const current = await browser.scripting.getRegisteredContentScripts({ ids: SCRIPTS.map(scriptId) });
  const same = (a: string[] = [], b: string[] = []) => a.length === b.length && a.every((x, i) => x === b[i]);
  for (const script of SCRIPTS) {
    const id = scriptId(script);
    const registered = current.find((c) => c.id === id);
    if (!on.has(script) || !matches.length) {
      if (registered) await browser.scripting.unregisterContentScripts({ ids: [id] });
      continue;
    }
    if (registered && same(registered.matches, matches) && same(registered.excludeMatches, exclude)) continue;
    const reg = {
      id,
      js: [`${script}.js`],
      matches,
      excludeMatches: exclude,
      allFrames: true,
      runAt: 'document_start' as const,
      world: 'ISOLATED' as const,
      persistAcrossSessions: true,
    };
    if (registered) await browser.scripting.updateContentScripts([reg]);
    else await browser.scripting.registerContentScripts([reg]);
  }
}
