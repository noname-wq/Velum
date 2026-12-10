/**
 * Managed configuration, runtime side: reads the organisation's policy from
 * `storage.managed` once per context and keeps it until the browser reports a
 * change (area `managed`). See `managed-core.ts`.
 *
 * Firefox for Android has no enterprise policies, and the design preview runs
 * outside the extension: both read an empty policy.
 */
import { browser } from 'wxt/browser';
import { isAndroid, isExtension } from '../platform/ext';
import { EMPTY_POLICY, validatePolicy, type Policy, type PolicyCheck } from './managed-core';

const NONE: PolicyCheck = { policy: EMPTY_POLICY, problems: [] };
const active = isExtension && !isAndroid;
let cached: Promise<PolicyCheck> | null = null;

if (active) {
  // Added when this module loads, so it runs before `kv.watch` listeners read the policy again.
  browser.storage.onChanged.addListener((_changes, area) => {
    if (area === 'managed') cached = null;
  });
}

/** The policy in effect and the entries that were ignored. */
export function readPolicy(): Promise<PolicyCheck> {
  if (!active) return Promise.resolve(NONE);
  // Without a policy Firefox rejects (“Managed storage manifest not found”);
  // DevTools pages in Firefox have no `storage.managed` at all.
  cached ??= Promise.resolve()
    .then(() => browser.storage.managed?.get(null) ?? {})
    .then(validatePolicy, () => NONE);
  return cached;
}

export const getPolicy = async (): Promise<Policy> => (await readPolicy()).policy;
