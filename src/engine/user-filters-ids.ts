/**
 * Dynamic rule ids and the origins key of the user's own filters. Kept apart
 * from `user-filters-core.ts` (and free of imports) so that `dnr.ts`, which the
 * popup loads, stays small.
 */

/** Dynamic rule ids `USER_RULE_BASE..USER_RULE_END - 1` hold the user's network filters. */
export const USER_RULE_BASE = 10_000;
export const USER_RULE_END = 30_000;
export const isUserRule = (ruleId: number) => ruleId >= USER_RULE_BASE && ruleId < USER_RULE_END;

/** `storage.local`: dynamic rule id → [rulesetId, source filter] of the user rules in effect. */
export const USER_RULES_KEY = 'userFilterRules';
