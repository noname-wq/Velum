/**
 * Leak hardening through the browser's own privacy settings (`privacy` API):
 *
 * - Hyperlink auditing: `<a ping>` makes the browser send a request to a
 *   tracking address when a link is clicked. Turning the setting off stops
 *   those requests at the source, without touching `navigator.sendBeacon`,
 *   which sites also use for things other than tracking.
 * - WebRTC: with `disable_non_proxied_udp`, WebRTC connects through the
 *   configured proxy (or over TCP when there is none), so a page cannot learn
 *   the real public or local address behind a proxy. Video calls may fail
 *   without a proxy, so it is off by default.
 *
 * These are browser-wide settings, so they also apply on paused sites. When a
 * switch is off, Velum releases the setting (`clear`) instead of forcing the
 * opposite value, so the browser's own choice or another extension's applies.
 */
import { browser } from 'wxt/browser';

export const WEBRTC_POLICY = 'disable_non_proxied_udp';

export interface LeakOptions {
  /** Turn hyperlink auditing (`<a ping>`) off. */
  blockPings: boolean;
  /** Limit WebRTC to the proxied interface. */
  webrtcProxyOnly: boolean;
}

export type LeakSetting = keyof LeakOptions;

export type LevelOfControl =
  | 'not_controllable'
  | 'controlled_by_other_extensions'
  | 'controllable_by_this_extension'
  | 'controlled_by_this_extension';

interface Setting<T> {
  get(details: object): Promise<{ value: T; levelOfControl: LevelOfControl }>;
  set(details: { value: T }): Promise<unknown>;
  clear(details: object): Promise<unknown>;
}

/** The browser setting behind each switch and the value Velum sets when it is on. */
function settings(): { [K in LeakSetting]: { setting: Setting<unknown>; value: unknown } } | null {
  const privacy = (browser as unknown as { privacy?: typeof chrome.privacy }).privacy;
  if (!privacy) return null;
  return {
    blockPings: { setting: privacy.websites.hyperlinkAuditingEnabled as unknown as Setting<unknown>, value: false },
    webrtcProxyOnly: { setting: privacy.network.webRTCIPHandlingPolicy as unknown as Setting<unknown>, value: WEBRTC_POLICY },
  };
}

/** Applies each switch: sets the hardened value when on, releases the setting when off. */
export async function syncLeakSettings(opts: LeakOptions): Promise<void> {
  const all = settings();
  if (!all) return;
  await Promise.all(
    (Object.keys(all) as LeakSetting[]).map(async (key) => {
      const { setting, value } = all[key];
      const current = await setting.get({});
      if (opts[key]) {
        if (current.levelOfControl === 'controlled_by_this_extension' && current.value === value) return;
        if (current.levelOfControl === 'not_controllable' || current.levelOfControl === 'controlled_by_other_extensions')
          return;
        await setting.set({ value });
      } else if (current.levelOfControl === 'controlled_by_this_extension') {
        await setting.clear({});
      }
    }),
  );
}

/**
 * Switches that are on but cannot take effect, because a policy or another
 * extension controls the setting, for a note in Settings.
 */
export async function blockedLeakSettings(): Promise<Partial<Record<LeakSetting, LevelOfControl>>> {
  const all = settings();
  if (!all) return {};
  const out: Partial<Record<LeakSetting, LevelOfControl>> = {};
  for (const key of Object.keys(all) as LeakSetting[]) {
    const { levelOfControl } = await all[key].setting.get({}).catch(() => ({ levelOfControl: 'not_controllable' as const }));
    if (levelOfControl === 'not_controllable' || levelOfControl === 'controlled_by_other_extensions')
      out[key] = levelOfControl;
  }
  return out;
}
