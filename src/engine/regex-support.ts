/** Whether the browser can run a filter's regular expression: one it refuses rejects the whole update it is part of. */
import { net } from './net';

const regexVerdicts = new Map<string, Promise<boolean>>();

/** Whether the browser can run a regular-expression filter (cached per expression). */
export function regexSupported(regex: string, caseSensitive: boolean): Promise<boolean> {
  const dnr = net();
  if (typeof dnr.isRegexSupported !== 'function') return Promise.resolve(true);
  const key = `${caseSensitive ? 1 : 0}${regex}`;
  let p = regexVerdicts.get(key);
  if (!p) {
    p = dnr
      .isRegexSupported({ regex, isCaseSensitive: caseSensitive })
      .then((r) => r.isSupported)
      .catch(() => false);
    regexVerdicts.set(key, p);
  }
  return p;
}
