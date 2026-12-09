/**
 * Syntax highlighting for the filter editor: splits one line of adblock filter
 * syntax into tokens. Purely presentational; `user-filters-core.ts` decides
 * what a filter means.
 */
import { COSMETIC_RE } from '../lists/syntax';

export type TokenKind =
  | 'comment'
  /** `!#if`, `!#include` and friends. */
  | 'directive'
  /** Sites a cosmetic filter applies to (`example.com,~www.example.com`). */
  | 'domain'
  /** `##`, `#@#`, `#?#`, `#%#`… */
  | 'separator'
  | 'selector'
  /** `+js(…)` / `//scriptlet(…)` and the scriptlet name. */
  | 'scriptlet'
  /** `@@` of an exception. */
  | 'exception'
  /** The URL pattern of a network filter. */
  | 'pattern'
  /** `$options` of a network filter. */
  | 'option';

export interface Token {
  text: string;
  kind: TokenKind;
}

/** Index of the `$` that starts a network filter's options, or -1. */
function optionsStart(line: string): number {
  // A regex pattern (`/…/`) may contain `$`: options start after its closing slash.
  let from = 0;
  const body = line.startsWith('@@') ? line.slice(2) : line;
  const offset = line.length - body.length;
  if (body.startsWith('/')) {
    const close = body.lastIndexOf('/');
    if (close > 0) from = offset + close;
  }
  return line.indexOf('$', from);
}

export function highlightLine(raw: string): Token[] {
  if (!raw) return [];
  const lead = /^\s*/.exec(raw)![0];
  const line = raw.slice(lead.length);
  const out: Token[] = lead ? [{ text: lead, kind: 'pattern' }] : [];
  if (line.startsWith('!#')) return [...out, { text: line, kind: 'directive' }];
  if (line.startsWith('!') || line.startsWith('[') || (line.startsWith('#') && !/^#@?[#?$%]/.test(line))) {
    return [...out, { text: line, kind: 'comment' }];
  }

  const c = COSMETIC_RE.exec(line);
  if (c) {
    const [, domains = '', sep = '', body = ''] = c;
    if (domains) out.push({ text: domains, kind: 'domain' });
    out.push({ text: sep, kind: 'separator' });
    const js = /^(\+js\(|\/\/scriptlet\()([^,)]*)([\s\S]*)$/.exec(body);
    if (js) {
      out.push({ text: js[1]!, kind: 'scriptlet' }, { text: js[2]!, kind: 'scriptlet' });
      if (js[3]) out.push({ text: js[3], kind: 'selector' });
    } else if (body) out.push({ text: body, kind: 'selector' });
    return out;
  }

  let rest = line;
  if (rest.startsWith('@@')) {
    out.push({ text: '@@', kind: 'exception' });
    rest = rest.slice(2);
  }
  const at = optionsStart(rest);
  if (at >= 0) {
    if (at > 0) out.push({ text: rest.slice(0, at), kind: 'pattern' });
    out.push({ text: rest.slice(at), kind: 'option' });
  } else if (rest) out.push({ text: rest, kind: 'pattern' });
  return out;
}
