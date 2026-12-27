/**
 * Compiles `$replace`, `$redirect-rule` and `$cname` filters (`modifiers-core.ts`),
 * for the bundled lists and for the user's filters. The address part of a filter
 * goes through the DNR converter as a plain blocking filter, and a resource name
 * as `$redirect`, which finds its file.
 */
import { converterFilter, filterOptions } from '../lists/network-options';
import { parseRedirect, parseReplace, type ModifierData } from './modifiers-core';
import type { NetCondition, NetRule } from './webrequest-core';

const nameOf = (option: string) => option.split('=', 1)[0]!.trim().toLowerCase();
const valueOf = (option: string) => (option.includes('=') ? option.slice(option.indexOf('=') + 1) : '');
const KINDS = ['replace', 'redirect-rule', 'cname'] as const;
type Kind = (typeof KINDS)[number];

const TYPES = new Set(
  ['doc', 'document', 'frame', 'subdocument', 'script', 'xhr', 'xmlhttprequest', 'css', 'stylesheet', 'image', 'font', 'media', 'object',
    'other', 'ping', 'beacon', 'websocket'].flatMap((t) => [t, `~${t}`]),
);

export interface ModifierLine {
  kind: Kind;
  source: string;
  except: boolean;
  important: boolean;
  value: string;
  /** What the converter is given. */
  filter: string;
  /** The filter names no resource types: for `$replace`, pages count as well. */
  anyType: boolean;
}

/** Whether a network filter is one of these. */
export function isModifier(filter: string): boolean {
  return /[$,](?:replace|redirect-rule|cname)\b/i.test(filter) && !!filterOptions(filter)?.options.some((o) => KINDS.includes(nameOf(o) as Kind));
}

/** Reads a modifier filter; null when Velum cannot apply it as written. */
export function readModifier(filter: string): ModifierLine | null {
  const parsed = filterOptions(filter);
  const option = parsed?.options.find((o) => KINDS.includes(nameOf(o) as Kind));
  if (!parsed || !option) return null;
  const kind = nameOf(option) as Kind;
  const except = parsed.pattern.startsWith('@@');
  const value = valueOf(option);
  const others = parsed.options.filter((o) => o !== option && nameOf(o) !== 'important');
  if (kind === 'cname' && (!except || others.length)) return null;
  if (kind === 'replace' && !(except && !value) && !parseReplace(value)) return null;
  if (kind === 'redirect-rule' && !except && !value) return null;
  const { name } = parseRedirect(value);
  // `none` keeps a request blocked where a filter of lower priority would redirect it.
  const resource = kind === 'redirect-rule' && !except && name !== 'none' ? [`redirect=${name}`] : [];
  const options = [...others, ...resource];
  const pattern = except ? parsed.pattern.slice(2) : parsed.pattern;
  return {
    kind,
    source: filter,
    except,
    important: parsed.options.some((o) => nameOf(o) === 'important'),
    value,
    filter: converterFilter(options.length ? `${pattern}$${options.join(',')}` : pattern),
    anyType: !others.some((o) => TYPES.has(nameOf(o))),
  };
}

/** Types whose responses are text; `$replace` without a type applies to all of them. */
const TEXT_TYPES = ['main_frame', 'sub_frame', 'stylesheet', 'script', 'object', 'xmlhttprequest', 'ping', 'other'];

/** Puts read filters and what the converter made of them (rules by the filter given) together. */
export function modifierData(
  lines: readonly ModifierLine[],
  converted: readonly { rule: Pick<NetRule, 'action' | 'condition'>; source: string }[],
): { data: ModifierData; missing: ModifierLine[] } {
  const rules = new Map<string, Pick<NetRule, 'action' | 'condition'>[]>();
  for (const { rule, source } of converted) rules.set(source, [...(rules.get(source) ?? []), rule]);
  const data: ModifierData = { replace: [], redirects: [], noUncloak: [] };
  const missing: ModifierLine[] = [];
  for (const line of lines) {
    const { kind, source, value } = line;
    const found = rules.get(line.filter) ?? [];
    const path = (r: (typeof found)[number]) => r.action.redirect?.extensionPath;
    const redirects = kind === 'redirect-rule' && line.filter.includes('redirect=');
    const usable = found.filter((r) => (redirects ? !!path(r) : r.action.type === 'block'));
    if (!usable.length) missing.push(line);
    for (const rule of usable) {
      const condition: NetCondition = rule.condition;
      const base = { condition, source, value, ...(line.except ? { except: true as const } : {}) };
      if (kind === 'cname') data.noUncloak.push({ condition: withoutTypes(condition), source });
      else if (kind === 'replace')
        data.replace.push({
          ...base,
          condition: line.anyType ? { ...withoutTypes(condition), resourceTypes: TEXT_TYPES } : condition,
          ...(line.except ? {} : parseReplace(value)!),
        });
      else {
        const { priority } = parseRedirect(value);
        data.redirects.push({
          ...base,
          ...(redirects ? { path: path(rule)! } : {}),
          ...(priority ? { priority } : {}),
          ...(line.important ? { important: true as const } : {}),
        });
      }
    }
  }
  return { data, missing };
}

const withoutTypes = ({ resourceTypes: _, excludedResourceTypes: __, ...rest }: NetCondition): NetCondition => rest;
