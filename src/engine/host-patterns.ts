/**
 * Host names and the match patterns made from them, shared by everything that
 * runs on some sites and not on others. Kept free of other engine modules: the
 * popup needs it too, and must not bundle the element-hiding engine for it.
 */
import type { HostScope } from '../storage/settings';

const HOST_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

/** Host plus parent domains, and `name.*` entity forms (e.g. `google.*`). */
export function hostCandidates(hostname: string): string[] {
  const labels = hostname.toLowerCase().replace(/\.$/, '').split('.');
  const out: string[] = [];
  for (let i = 0; i < labels.length - 1; i++) out.push(labels.slice(i).join('.'));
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

/** Whether a page on `hostname` is in `scope`. */
export function inScope(hostname: string, scope: HostScope): boolean {
  return matchesAny(hostname, new Set(scope.hosts)) !== scope.all;
}
