import { describe, expect, it } from 'vitest';
import {
  cutRanges,
  elementRange,
  headerOf,
  isSupportedHtmlFilter,
  numberTags,
  pageCharset,
  scanTags,
} from '../src/engine/html-filter-core';
import { applyConditionals, FIREFOX_ENV } from '../src/lists/preprocess';
import { collectHtmlFilters } from '../scripts/lib/html';
import { isSupportedProcedural, isValidSelector } from '../scripts/lib/split';

const checks = { isValidSelector, isSupportedProcedural };
const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder().decode(b);

/** The page without the n-th element of a name. */
function without(html: string, name: string, nth = 0): string | null {
  const tags = scanTags(html);
  const at = tags.map((t, i) => (t.name === name && !t.close ? i : -1)).filter((i) => i >= 0)[nth]!;
  const range = elementRange(tags, at);
  return range && text(cutRanges(bytes(html), [range]));
}
const names = (html: string) => scanTags(html).map((t) => (t.close ? '/' : '') + t.name);

describe('scanTags', () => {
  it('finds tags past quotes, comments and odd markup', () => {
    expect(names('<!DOCTYPE html><a title="<b>" x=\'>\'><!-- <i> --></a>')).toEqual(['a', '/a']);
    expect(names('a < b <3 </ x> <?xml <p>?> <!-- a --!><b>')).toEqual(['b']);
    expect(names('<!--><i><!---><u>')).toEqual(['i', 'u']);
    expect(names('<div a=b/c"d ="x" "q>r</div>')).toEqual(['div', '/div']);
    expect(names('<P/><IMG src=x/>')).toEqual(['p', 'img']);
    expect(names('<div a="unclosed <b>')).toEqual([]);
  });

  it('reads scripts and other raw text to their own end', () => {
    expect(names('<script>if (a<b) x = "<p>"</script ><p>')).toEqual(['script', 'p']);
    expect(names('<title><b></title><textarea></text></textarea><i>')).toEqual(['title', 'textarea', 'i']);
    expect(names('<script><!-- <script></script> --></script><p>')).toEqual(['script', 'p']);
    expect(names('<script><!-- </script><p>')).toEqual(['script', 'p']);
    expect(names('<script><!--> <script></script><p>')).toEqual(['script', 'p']);
    expect(names('<script>never closed <p>')).toEqual(['script']);
  });
});

describe('elementRange', () => {
  it('cuts whole elements and nothing else', () => {
    expect(without('<head><script src=a></script><script>b</script></head>', 'script', 1)).toBe('<head><script src=a></script></head>');
    expect(without('<head><meta http-equiv="refresh" content="0"><link></head>', 'meta')).toBe('<head><link></head>');
    expect(without('<div><div>a</div>b</div>c', 'div')).toBe('c');
    expect(without('<div><div>a</div>b</div>c', 'div', 1)).toBe('<div>b</div>c');
  });

  it('leaves elements whose end is uncertain', () => {
    expect(without('<ul><li>a<li>b</ul>', 'li')).toBeNull();
    expect(without('<div><div>a</div>', 'div')).toBeNull();
    expect(without('<svg><g/><g></g></svg>', 'g')).toBeNull();
  });

  it('joins ranges that overlap', () => {
    expect(text(cutRanges(bytes('0123456789'), [[5, 7], [1, 4], [2, 3], [6, 8]]))).toBe('0489');
  });
});

describe('numberTags', () => {
  it('numbers start tags and keeps every other byte', () => {
    const page = Uint8Array.from([...bytes('<p class=x>'), 0xe9, 0x80, ...bytes('</p><br/>')]);
    const html = new TextDecoder('windows-1252').decode(page);
    const out = new TextDecoder('windows-1252').decode(numberTags(page, scanTags(html)));
    expect(out).toBe('<p data-velum-at="0" class=x>é€</p><br data-velum-at="2"/>');
  });
});

describe('pageCharset', () => {
  const none = bytes('<p>');
  it('follows the header, then the page, as browsers do', () => {
    expect(pageCharset('text/html; charset=Shift_JIS', bytes('<meta charset=utf-8>'))).toBe('shift_jis');
    expect(pageCharset('text/html', bytes('<meta charset="koi8-u">'))).toBe('koi8-u');
    expect(pageCharset('text/html', bytes('<meta http-equiv=content-type content="text/html; charset=gbk">'))).toBe('gbk');
    expect(pageCharset('text/html; charset=nonsense', none)).toBe('windows-1252');
    expect(pageCharset('text/html; charset=gbk', Uint8Array.of(0xef, 0xbb, 0xbf))).toBe('utf-8');
  });

  it('leaves encodings where tags cannot be found by bytes', () => {
    expect(pageCharset('text/html; charset=utf-16', none)).toBeNull();
    expect(pageCharset('text/html', Uint8Array.of(0xff, 0xfe, 0x3c, 0))).toBeNull();
    expect(pageCharset('text/html; charset=iso-2022-jp', none)).toBeNull();
  });
});

describe('HTML filters', () => {
  it('knows which it can run', () => {
    for (const ok of [
      'script:has-text(/a|b/)',
      'script[src*="x"]',
      'meta[http-equiv="refresh"]',
      'div:upward(1) > script:not(:has-text(a))',
      'responseheader(location)',
    ])
      expect(isSupportedHtmlFilter(ok, checks), ok).toBe(true);
    for (const no of ['script:remove()', 'a:style(color: red)', 'a:matches-css(color: red)', 'template:content(script)', 'responseheader(server)', 'a[', ''])
      expect(isSupportedHtmlFilter(no, checks), no).toBe(false);
    expect(headerOf('responseheader( Refresh )')).toBe('refresh');
    expect(headerOf('script')).toBeNull();
  });

  it('are read from a list for Firefox', () => {
    const list = `
!#if cap_html_filtering
a.com,b.*,~c.a.com##^script:has-text(x)
!#else
a.com##+js(nostif)
!#endif
a.com##.ad
##^script
b.com##^template:content(script)
d.com#@#^script:has-text(x)`;
    expect(collectHtmlFilters(applyConditionals(list, FIREFOX_ENV))).toEqual({
      filters: { 'a.com': ['script:has-text(x)'], 'b.*': ['script:has-text(x)'] },
      except: { 'c.a.com': ['script:has-text(x)'], 'd.com': ['script:has-text(x)'] },
      count: 2,
      skipped: 2,
    });
  });
});
