import { describe, expect, it } from 'vitest';
import { nativeFragments, parseProcedural, splitSelectorList } from '../src/engine/procedural';
import { isSupportedProcedural } from '../scripts/lib/split';

describe('parseProcedural', () => {
  it('returns false for plain CSS', () => {
    expect(parseProcedural('.ad > div:not(.x)')).toBe(false);
    expect(parseProcedural('.a:has(.b)')).toBe(false);
  });

  it('parses chained operators and continuation CSS', () => {
    expect(parseProcedural('.post:has-text(/sponsored/i):upward(2) > .body')).toEqual({
      tasks: [
        { op: 'query', css: '.post' },
        { op: 'has-text', text: '/sponsored/i' },
        { op: 'upward', n: 2, css: '' },
        { op: 'query', css: ':scope > .body' },
      ],
      action: { type: 'hide' },
    });
    expect(parseProcedural('div:-abp-contains(Ad).big')?.valueOf()).toMatchObject({
      tasks: [{ op: 'query', css: 'div' }, { op: 'has-text', text: 'Ad' }, { op: 'match', css: '.big' }],
    });
  });

  it('parses procedural :has() / :not() and actions', () => {
    const p = parseProcedural('article:has(> h2:has-text(Ad)):not(:has-text(Keep)):remove()');
    expect(p && p.action).toEqual({ type: 'remove' });
    expect(p && p.tasks.map((t) => t.op)).toEqual(['query', 'has', 'not']);
    expect(parseProcedural('.x:style(height: 0 !important; margin: 0)')).toMatchObject({
      action: { type: 'style', decls: [['height', '0'], ['margin', '0']] },
    });
    expect(parseProcedural('.x:remove-attr(onclick)')).toMatchObject({ action: { type: 'remove-attr', names: 'onclick' } });
  });

  it('rejects what it cannot run safely', () => {
    expect(parseProcedural('.x:remove():has-text(a)')).toBeNull();
    expect(parseProcedural('.x:style(background: url(https://x))')).toBeNull();
    expect(parseProcedural('.x:has-text(/[unclosed/)')).toBeNull();
    expect(parseProcedural('.x:upward(0)')).toBeNull();
    expect(parseProcedural('.x:has-text(a')).toBeNull();
  });

  it('exposes native fragments for compile-time validation', () => {
    const p = parseProcedural('.a:has-text(x):upward(.wrap) .b');
    expect(p && nativeFragments(p)).toEqual(['.a', '.wrap', ':scope .b']);
    expect(isSupportedProcedural('.a:has-text(x) .b[')).toBe(false);
    expect(isSupportedProcedural('.a:has-text(x), .b:upward(1)')).toBe(true);
  });

  it('splits selector lists at top level only', () => {
    expect(splitSelectorList('.a:has-text(x, y), .b:not(.c, .d)')).toEqual(['.a:has-text(x, y)', '.b:not(.c, .d)']);
  });
});
