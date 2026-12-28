/**
 * Host names and the match patterns made from them, shared by everything that
 * runs on some sites and not on others. Kept free of other engine modules: the
 * popup needs it too, and must not bundle the element-hiding engine for it.
 */
import type { HostScope } from '../storage/settings';

/** A name with a dot, or `localhost` (its subdomains included, as in the network rules). */
const HOST_RE = /^(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)+)$/;

/** Host plus parent domains, and `name.*` entity forms (e.g. `google.*`). */
export function hostCandidates(hostname: string): string[] {
  const labels = hostname.toLowerCase().replace(/\.$/, '').split('.');
  // The host itself also when it has no dot (`localhost`, `[::1]`); a bare top-level domain otherwise never matches.
  const out: string[] = labels.length === 1 ? [labels[0]!] : [];
  for (let i = 0; i < labels.length - 1; i++) out.push(labels.slice(i).join('.'));
  if (labels.length > 1 && labels.at(-1) === 'localhost') out.push('localhost');
  // Entities: strip one or two trailing labels (covers .com and .co.uk).
  for (let i = 0; i < labels.length; i++) {
    for (const k of [1, 2]) {
      if (labels.length - i - k >= 1) out.push(`${labels.slice(i, labels.length - k).join('.')}.*`);
    }
  }
  return out;
}

export function matchesAny(hostname: string, hosts: ReadonlySet<string>): boolean {
  return hostCandidates(hostname).some((h) => hosts.has(h));
}

/** `*://host/*` and `*://*.host/*` for each valid host. */
export function excludePatterns(hosts: Iterable<string>): string[] {
  const out: string[] = [];
  for (const h of new Set(hosts)) {
    if (!HOST_RE.test(h)) continue;
    out.push(`*://${h}/*`, `*://*.${h}/*`);
  }
  return out;
}

const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** One match pattern per host; `*.host` also matches the host itself. */
export function hostMatchPatterns(hosts: Iterable<string>): string[] {
  const out: string[] = [];
  for (const h of new Set(hosts)) {
    if (IPV4_RE.test(h)) out.push(`*://${h}/*`);
    else if (HOST_RE.test(h)) out.push(`*://*.${h}/*`);
  }
  return out;
}

/** Hostname of a web page URL, or null for other schemes. */
export function webHostname(url: string | undefined): string | null {
  try {
    const u = new URL(url ?? '');
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname : null;
  } catch {
    return null;
  }
}

/** A frame as `webNavigation` describes it; `parentFrameId` is negative for a page's own. */
export interface FrameNode {
  frameId: number;
  parentFrameId: number;
  url: string;
}

/**
 * Where a frame is: the site of its page (null for the page itself) and the host
 * its filters go by. A frame without an address of its own (`about:blank`,
 * `srcdoc`, `blob:`) goes by the nearest frame around it that has one.
 *
 * Follows the frames upwards rather than taking frame 0, which is the page on
 * screen even for frames of a page the browser is loading ahead of time.
 */
export function framePlace(frame: FrameNode, frames: readonly FrameNode[]): { host: string | null; site: string | null } {
  const byId = new Map(frames.map((f) => [f.frameId, f]));
  let host = webHostname(frame.url);
  let at = frame;
  // Each step goes one frame up; the limit only guards against a broken tree.
  for (let i = 0; at.parentFrameId >= 0 && i <= frames.length; i++) {
    const parent = byId.get(at.parentFrameId);
    if (!parent) return { host, site: null };
    at = parent;
    host ??= webHostname(at.url);
  }
  return { host, site: at === frame ? null : webHostname(at.url) };
}

/** Whether a page on `hostname` is in `scope`. */
export function inScope(hostname: string, scope: HostScope): boolean {
  return matchesAny(hostname, new Set(scope.hosts)) !== scope.all;
}

/** A frame as scriptlets see it. */
export interface ScriptletFrame {
  /** The host its filters go by (`framePlace`). */
  hostname: string;
  /** The site of the page around it, for `host>>` filters; null for the page itself and where that site is out of scope. */
  site: string | null;
  /** The frame has no web address of its own: only filters for the frames inside a site apply. */
  blank: boolean;
}

/** How scriptlets see a frame, or null when they do not run in it. Used where they are injected and where they are listed. */
export function scriptletFrame(frame: FrameNode, frames: readonly FrameNode[], scope: HostScope): ScriptletFrame | null {
  const { host, site } = framePlace(frame, frames);
  if (!host || !inScope(host, scope)) return null;
  return { hostname: host, site: site && inScope(site, scope) ? site : null, blank: !webHostname(frame.url) };
}
