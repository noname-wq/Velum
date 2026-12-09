/**
 * Scriptlet filter arguments: uBlock Origin `+js(...)` and AdGuard
 * `//scriptlet(...)` syntax. Shared by the list compiler and the runtime parser
 * of the user's own filters.
 */

/**
 * Splits uBlock Origin `+js(...)` arguments: comma-separated, `\,` escapes a
 * comma, and an argument wrapped in matching quotes is taken verbatim.
 */
export function splitUboArgs(inner: string): string[] {
  const out: string[] = [];
  let i = 0;
  const n = inner.length;
  while (i <= n) {
    while (i < n && inner[i] === ' ') i++;
    const q = inner[i];
    if (q === '"' || q === "'" || q === '`') {
      let j = i + 1;
      let s = '';
      while (j < n && inner[j] !== q) {
        if (inner[j] === '\\' && inner[j + 1] === q) j++;
        s += inner[j++];
      }
      let k = j + 1;
      while (k < n && inner[k] === ' ') k++;
      if (j < n && (k >= n || inner[k] === ',')) {
        out.push(s);
        i = k + 1;
        if (k >= n) break;
        continue;
      }
    }
    let s = '';
    while (i < n && inner[i] !== ',') {
      if (inner[i] === '\\' && inner[i + 1] === ',') i++;
      s += inner[i++];
    }
    out.push(s.trim());
    i++;
  }
  return out;
}

/** Parses AdGuard `//scriptlet('name', 'arg', "arg")` arguments. */
export function splitAdgArgs(inner: string): string[] | null {
  const out: string[] = [];
  let i = 0;
  const n = inner.length;
  while (i < n) {
    while (i < n && /[\s,]/.test(inner[i]!)) i++;
    if (i >= n) break;
    const q = inner[i];
    if (q !== '"' && q !== "'") return null;
    let s = '';
    i++;
    while (i < n && inner[i] !== q) {
      if (inner[i] === '\\' && i + 1 < n) i++;
      s += inner[i++];
    }
    if (i >= n) return null;
    out.push(s);
    i++;
    while (i < n && inner[i] === ' ') i++;
    if (i < n && inner[i] !== ',') return null;
  }
  return out;
}
