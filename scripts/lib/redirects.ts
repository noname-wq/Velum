/**
 * `$redirect` resources. The DNR converter maps a filter's redirect name (uBO or
 * AdGuard spelling) to a file name from AdGuard Scriptlets' redirect resources
 * and emits `action.redirect.extensionPath = <REDIRECTS_PATH>/<file>`. Those
 * files are copied into the extension and exposed as web-accessible resources
 * (see `wxt.config.ts`).
 */
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DnrRule } from './optimize';

/** Extension path redirect resources are served from (no trailing slash). */
export const REDIRECTS_PATH = '/redirects';

export function redirectSourceDir(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.resolve('@adguard/scriptlets'))), 'redirect-files');
}

/**
 * Checks every redirect rule against the shipped resources. A rule whose
 * resource does not exist is turned into a plain block, which is what the
 * filter would do in uBlock Origin without the resource.
 */
export function checkRedirects<T extends DnrRule>(
  rules: T[],
  available: ReadonlySet<string>,
): { rules: T[]; used: Set<string>; missing: number } {
  const used = new Set<string>();
  let missing = 0;
  const out = rules.map((rule) => {
    const extensionPath = (rule.action.redirect as { extensionPath?: string } | undefined)?.extensionPath;
    if (rule.action.type !== 'redirect' || !extensionPath) return rule;
    const file = extensionPath.startsWith(`${REDIRECTS_PATH}/`) ? extensionPath.slice(REDIRECTS_PATH.length + 1) : '';
    if (file && available.has(file)) {
      used.add(file);
      return rule;
    }
    missing++;
    return { ...rule, action: { type: 'block' } };
  });
  return { rules: out, used, missing };
}

let availableCache: Promise<Set<string>> | null = null;

export async function resolveRedirects<T extends DnrRule>(rules: T[]) {
  availableCache ??= readdir(redirectSourceDir()).then((files) => new Set(files));
  return checkRedirects(rules, await availableCache);
}
