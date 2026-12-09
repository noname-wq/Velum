/**
 * “Fix this site”, popup side: reads the flow state and sends the user's
 * answers to the background. In the design preview the flow runs locally on
 * demo suspects.
 */
import { browser } from 'wxt/browser';
import { isExtension } from '../platform/ext';
import { answer, fixKey, startFix, type FixState, type Suspect } from './fix-core';
import type { FixMessage } from './fix';

export async function getFixState(tabId: number): Promise<FixState | null> {
  if (!isExtension) return preview;
  const key = fixKey(tabId);
  return ((await browser.storage.session.get(key))[key] as FixState | undefined) ?? null;
}

export async function sendFix(msg: FixMessage): Promise<FixState | null> {
  if (!isExtension) return previewFlow(msg);
  const res = (await browser.runtime.sendMessage(msg)) as { ok: boolean; state?: FixState | null; error?: string };
  if (!res?.ok) throw new Error(res?.error ?? 'Velum did not respond');
  return res.state ?? null;
}

// ── Design preview ──────────────────────────────────────────────────────────
const DEMO_SUSPECTS: Suspect[] = [
  { kind: 'requests', host: 'securepubads.g.doubleclick.net', count: 6, rulesets: ['ads-easylist'] },
  { kind: 'requests', host: 'cdn.cookielaw.org', count: 2, rulesets: ['annoyances-adguard-cookies'] },
  { kind: 'requests', host: 'www.google-analytics.com', count: 2, rulesets: ['trackers-easyprivacy'] },
  { kind: 'requests', host: 'static.chartbeat.com', count: 1, rulesets: ['trackers-easyprivacy'] },
  { kind: 'cosmetics' },
  { kind: 'scriptlets' },
  { kind: 'autoReject' },
];
let preview: FixState | null = null;

async function previewFlow(msg: FixMessage): Promise<FixState | null> {
  await new Promise((r) => setTimeout(r, 600));
  switch (msg.type) {
    case 'fix:start':
      preview = startFix(msg.tabId, 'news.example.com', DEMO_SUSPECTS);
      break;
    case 'fix:answer':
      if (preview) preview = answer(preview, msg.works);
      break;
    default:
      preview = null;
  }
  return preview;
}

