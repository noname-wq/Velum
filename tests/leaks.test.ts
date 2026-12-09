import { beforeEach, describe, expect, it } from 'vitest';
import { browser } from 'wxt/browser';
import { blockedLeakSettings, syncLeakSettings, WEBRTC_POLICY, type LevelOfControl } from '../src/engine/leaks';

/** A browser setting as the `privacy` API exposes it, with a default value and a level of control. */
function fakeSetting<T>(defaultValue: T, level: LevelOfControl = 'controllable_by_this_extension') {
  const state = { value: defaultValue, level, sets: 0, clears: 0 };
  return {
    state,
    get: async () => ({ value: state.value, levelOfControl: state.level }),
    set: async ({ value }: { value: T }) => {
      state.sets++;
      state.value = value;
      state.level = 'controlled_by_this_extension';
    },
    clear: async () => {
      state.clears++;
      state.value = defaultValue;
      state.level = 'controllable_by_this_extension';
    },
  };
}

let pings: ReturnType<typeof fakeSetting<boolean>>;
let webrtc: ReturnType<typeof fakeSetting<string>>;

beforeEach(() => {
  pings = fakeSetting(true);
  webrtc = fakeSetting('default');
  (browser as unknown as { privacy: unknown }).privacy = {
    websites: { hyperlinkAuditingEnabled: pings },
    network: { webRTCIPHandlingPolicy: webrtc },
  };
});

describe('leak hardening', () => {
  it('sets the hardened values for switches that are on', async () => {
    await syncLeakSettings({ blockPings: true, webrtcProxyOnly: true });
    expect(pings.state).toMatchObject({ value: false, level: 'controlled_by_this_extension' });
    expect(webrtc.state).toMatchObject({ value: WEBRTC_POLICY, level: 'controlled_by_this_extension' });
  });

  it('does not set a value again when it already holds it', async () => {
    await syncLeakSettings({ blockPings: true, webrtcProxyOnly: false });
    await syncLeakSettings({ blockPings: true, webrtcProxyOnly: false });
    expect(pings.state.sets).toBe(1);
    expect(webrtc.state.sets).toBe(0);
  });

  it('releases a setting when its switch is turned off, instead of forcing the opposite', async () => {
    await syncLeakSettings({ blockPings: true, webrtcProxyOnly: true });
    await syncLeakSettings({ blockPings: false, webrtcProxyOnly: false });
    expect(pings.state).toMatchObject({ value: true, level: 'controllable_by_this_extension', clears: 1 });
    expect(webrtc.state).toMatchObject({ value: 'default', clears: 1 });
  });

  it('leaves a setting alone when it does not control it', async () => {
    await syncLeakSettings({ blockPings: false, webrtcProxyOnly: false });
    expect(pings.state.clears + webrtc.state.clears).toBe(0);
  });

  it('reports settings that a policy or another extension controls', async () => {
    pings.state.level = 'controlled_by_other_extensions';
    webrtc.state.level = 'not_controllable';
    await syncLeakSettings({ blockPings: true, webrtcProxyOnly: true });
    expect(pings.state.sets + webrtc.state.sets).toBe(0);
    expect(await blockedLeakSettings()).toEqual({
      blockPings: 'controlled_by_other_extensions',
      webrtcProxyOnly: 'not_controllable',
    });
    pings.state.level = 'controllable_by_this_extension';
    expect(await blockedLeakSettings()).toEqual({ webrtcProxyOnly: 'not_controllable' });
  });
});
