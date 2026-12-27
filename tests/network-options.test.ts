import { describe, expect, it } from 'vitest';
import { converterFilter, filterKey, filterOptions, isBadfilter, isTrackerPage } from '../src/lists/network-options';
import { cancelledBy, withoutCancelled } from '../scripts/lib/badfilter';
import { splitList } from '../scripts/lib/split';

describe('options of a network filter', () => {
  it('are found where the converter finds them', () => {
    expect(filterOptions('||a.com^$script,domain=b.com')).toEqual({ pattern: '||a.com^', options: ['script', 'domain=b.com'] });
    expect(filterOptions('/^https:\\/\\/a\\.com\\/x$/$script,3p')).toEqual({ pattern: '/^https:\\/\\/a\\.com\\/x$/', options: ['script', '3p'] });
    expect(filterOptions('||a.com^$removeparam=/^utm$/')).toEqual({ pattern: '||a.com^', options: ['removeparam=/^utm$/'] });
    expect(filterOptions('$script,3p')).toEqual({ pattern: '', options: ['script', '3p'] });
    expect(filterOptions('||a.com/$doc,urlskip=/([^/]+$)/ -base64')).toEqual({ pattern: '||a.com/', options: ['doc', 'urlskip=/([^/]+$)/ -base64'] });
    for (const f of ['||a.com^', '/^https:\\/\\/a\\.com\\/x$/', '||a.com/$', '||a.com/?p=\\$x']) expect(filterOptions(f), f).toBeNull();
  });

  it('keep commas that belong to a value', () => {
    expect(filterOptions('*$script,to=/^[a-z]{8,12}\\.com$/,3p')?.options).toEqual(['script', 'to=/^[a-z]{8,12}\\.com$/', '3p']);
    expect(filterOptions('||a.com^$replace=/a\\,b/c/,xhr')?.options).toEqual(['replace=/a\\,b/c/', 'xhr']);
    expect(filterOptions('||a.com^$doc,reason="Not the site, a copy"')?.options).toEqual(['doc', 'reason="Not the site, a copy"']);
  });
});

describe('filters for the converter', () => {
  it('write from= as domain= and leave the reason out', () => {
    expect(converterFilter('*$script,3p,from=a.com|~b.a.com')).toBe('*$script,3p,domain=a.com|~b.a.com');
    expect(converterFilter('||a.com^$FROM=b.com')).toBe('||a.com^$domain=b.com');
    expect(converterFilter('||evil.com^$doc,reason="Not the site, a copy"')).toBe('||evil.com^$doc');
    expect(converterFilter('||evil.com^$reason=malicious')).toBe('||evil.com^');
  });

  it('are otherwise the same', () => {
    for (const f of ['||a.com^', '||a.com/?from=b', '||a.com/x$script,domain=b.com', '@@||a.com^$ghide', '||a.com/go?a,from=x']) expect(converterFilter(f), f).toBe(f);
  });
});

describe('the key of a filter', () => {
  it('is the same for every spelling', () => {
    const key = filterKey('||a.com^$third-party,script,domain=b.com|c.com');
    for (const f of ['||a.com^$script,3p,from=c.com|b.com', '||A.com^$script,~first-party,domain=B.com|c.com,badfilter', '||a.com^*$~1p,_,script,domain=b.com|c.com']) expect(filterKey(f), f).toBe(key);
    expect(filterKey('||a.com^')).toBe(filterKey('||a.com^$badfilter'));
    expect(filterKey('*$xhr')).toBe(filterKey('$xmlhttprequest'));
  });

  it('differs where the filter does', () => {
    const filters = ['||a.com^', '||a.com', '@@||a.com^', '||a.com^$3p', '||a.com^$1p', '||a.com^$script', '||a.com^$~script', '||a.com^$script,domain=b.com', '||a.com^$script,domain=~b.com', '||a.com/X$match-case', '||a.com/x$match-case', '/a.com/', '/a\\.com/', '||a.com^$redirect=noopjs', '||a.com^$redirect-rule=noopjs', '||a.com^$reason=tracker'];
    expect(new Set(filters.map(filterKey)).size).toBe(filters.length);
  });

  it('knows a cancelling filter', () => {
    expect(isBadfilter('||a.com^$script,badfilter')).toBe(true);
    expect(isBadfilter('||a.com^$badfilter')).toBe(true);
    for (const f of ['||a.com/badfilter', '||a.com/?x,badfilter=1', '||a.com^$script']) expect(isBadfilter(f), f).toBe(false);
  });
});

it('tells a click tracker blocked as a page', () => {
  expect(isTrackerPage('||adjust.com^$doc,reason=tracker')).toBe(true);
  for (const f of ['||evil.com^$doc,reason=malicious', '||a.com^$script,reason=tracker', '||a.com^$doc']) expect(isTrackerPage(f), f).toBe(false);
});

describe('$badfilter across lists', () => {
  const unbreak = ['! ||comment.com^$badfilter', '||ads.com^$badfilter', '||t.com^$3p,script,badfilter', '||part.com^$domain=a.com,badfilter', '@@||site.com^$ghide,badfilter', 'a.com##.x$badfilter'].join('\n');
  const keys = cancelledBy(unbreak);

  it('takes the cancelled filters out of the others', () => {
    const list = ['! ||ads.com^', '||ads.com^', 'ads.com', '0.0.0.0 ads.com', '||t.com^$script,third-party', '||t.com^$script', '||part.com^$domain=a.com|b.com', '@@||site.com^$generichide', '||comment.com^', 'a.com##.x', '##.ads'];
    const { text, removed } = withoutCancelled(list.join('\n'), keys);
    expect(text.split('\n')).toEqual(['! ||ads.com^', '||t.com^$script', '||part.com^$domain=a.com|b.com', '||comment.com^', 'a.com##.x', '##.ads']);
    expect(removed).toBe(5);
  });

  it('leaves only the cancelling filters with sites to the converter', () => {
    expect(withoutCancelled(unbreak, keys)).toEqual({ text: ['! ||comment.com^$badfilter', '||part.com^$domain=a.com,badfilter', 'a.com##.x$badfilter'].join('\n'), removed: 0 });
    expect(withoutCancelled('||a.com^', new Set())).toEqual({ text: '||a.com^', removed: 0 });
  });

  it('keeps a filter that replaces a cancelled one by adding a reason', () => {
    const text = '||a.com^$doc\n||a.com^$doc,badfilter\n||a.com^$doc,reason=scam';
    expect(withoutCancelled(text, cancelledBy(text))).toEqual({ text: '||a.com^$doc,reason=scam', removed: 1 });
  });

  it('never makes an exception of a cancelled one', () => {
    const { cosmetic, noScriptletHosts, network } = splitList('@@||site.com^$ghide,badfilter\n@@||other.com^$ehide,badfilter');
    expect([...cosmetic.genericHideHosts, ...cosmetic.elemHideHosts, ...noScriptletHosts]).toEqual([]);
    expect(network).toHaveLength(2);
  });
});
