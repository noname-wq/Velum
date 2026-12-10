import { describe, expect, it } from 'vitest';
import { CATALOG, rulesetIdFor } from '../src/lists/catalog';
import {
  browserLabel,
  hidingFilters,
  MAX_TRACKER_URL,
  pageAddress,
  parseReportRoute,
  reportableList,
  reportBody,
  reportRoute,
  reportTitle,
  trackerLink,
  type ReportDraft,
} from '../src/engine/report-core';

const draft = (over: Partial<ReportDraft> = {}): ReportDraft => ({
  kind: 'breakage',
  page: 'https://news.example.com/article',
  list: 'EasyList',
  details: 'Video does not play.',
  part: 'requests',
  host: 'cdn.example.net',
  filters: ['||cdn.example.net^$third-party'],
  browser: 'Chrome 143',
  version: '0.7.0',
  ...over,
});

describe('catalogue trackers', () => {
  it('names a tracker for every list with a public one', () => {
    expect(reportableList('ads-easylist')?.report.repo).toBe('easylist/easylist');
    expect(reportableList('ads-ubo-filters')?.report.repo).toBe('uBlockOrigin/uAssets');
    expect(reportableList('security-urlhaus')?.report.site).toBe('gitlab');
    expect(reportableList('ads-peter-lowe')).toBeUndefined();
    expect(reportableList('user-mine')).toBeUndefined();
    for (const l of CATALOG.filter((l) => l.report)) expect(l.report!.repo).toMatch(/^[\w.-]+\/[\w.-]+$/);
  });
});

describe('page address', () => {
  it('keeps origin and path only', () => {
    expect(pageAddress('https://a.example/p/q?token=secret#frag')).toBe('https://a.example/p/q');
    expect(pageAddress('chrome://settings')).toBeNull();
    expect(pageAddress('not a url')).toBeNull();
  });
});

describe('report route', () => {
  it('round-trips through the dashboard parameters', () => {
    const req = {
      kind: 'missed' as const,
      page: 'https://a.example/x?y=1',
      lists: ['ads-easylist', 'annoyances-adguard-popups'],
      selectors: ['.ad-box', 'div[id^="sponsor"]'],
      tab: 12,
    };
    const route = reportRoute(req);
    expect(route.startsWith('report?')).toBe(true);
    expect(parseReportRoute(new URLSearchParams(route.slice('report?'.length)))).toEqual(req);
  });

  it('drops unknown lists, kinds and fields of other kinds', () => {
    const p = new URLSearchParams({ kind: 'breakage', page: 'https://a.example/', lists: 'ads-easylist,bogus', part: 'requests', host: 'Cdn.Example.net' });
    p.append('selector', '.x');
    expect(parseReportRoute(p)).toEqual({ kind: 'breakage', page: 'https://a.example/', lists: ['ads-easylist'], part: 'requests', host: 'cdn.example.net' });
    expect(parseReportRoute(new URLSearchParams({ kind: 'spam', page: 'https://a.example/' }))).toBeNull();
    expect(parseReportRoute(new URLSearchParams({ kind: 'missed', page: 'javascript:alert(1)' }))).toBeNull();
    expect(parseReportRoute(new URLSearchParams({ kind: 'breakage', page: 'https://a.example/', host: 'a b/c' }))?.host).toBeUndefined();
  });
});

describe('issue text', () => {
  it('titles by host and kind', () => {
    expect(reportTitle({ kind: 'missed', page: 'https://www.example.com/a' })).toBe('www.example.com: missed ad or annoyance');
    expect(reportTitle({ kind: 'dangerous', page: 'https://x.example/' })).toContain('false positive');
  });

  it('puts addresses in code spans and lists the filters', () => {
    const body = reportBody(draft());
    expect(body).toContain('`https://news.example.com/article`');
    expect(body).toContain('blocking requests to `cdn.example.net`');
    expect(body).toContain('```adblock\n||cdn.example.net^$third-party\n```');
    expect(body).toContain('- Browser: Chrome 143');
    expect(body).toContain('Velum 0.7.0');
  });

  it('suggests site-specific hiding filters', () => {
    expect(hidingFilters('https://www.example.com/a', ['.ad', '#banner'])).toEqual(['example.com##.ad', 'example.com###banner']);
    expect(reportBody(draft({ kind: 'missed', filters: ['example.com##.ad'] }))).toContain('### Suggested filters');
  });

  it('falls back to a default description', () => {
    expect(reportBody(draft({ details: '  ' }))).toContain('does not work properly');
  });
});

describe('tracker link', () => {
  const issue = { title: 'news.example.com: site breakage', body: reportBody(draft()), page: 'https://news.example.com/article' };

  it('fills a GitHub markdown template through body', () => {
    const link = trackerLink(reportableList('ads-easylist')!.report, issue);
    const u = new URL(link.url);
    expect(u.origin + u.pathname).toBe('https://github.com/easylist/easylist/issues/new');
    expect(u.searchParams.get('template')).toBe('custom.md');
    expect(u.searchParams.get('body')).toBe(issue.body);
    expect(link.pasteBody).toBe(false);
  });

  it('fills issue-form fields by id', () => {
    const u = new URL(trackerLink(reportableList(rulesetIdFor(CATALOG.find((l) => l.id === 'adguard-cookies')!))!.report, issue).url);
    expect(u.searchParams.get('url')).toBe(issue.page);
    expect(u.searchParams.get('comments')).toBe(issue.body);
  });

  it('leaves the body to paste where the form cannot take it', () => {
    const link = trackerLink(reportableList('ads-ubo-filters')!.report, issue);
    expect(link.pasteBody).toBe(true);
    expect(new URL(link.url).searchParams.get('title')).toBe(issue.title);
  });

  it('uses GitLab parameters', () => {
    const link = trackerLink(reportableList('security-phishing')!.report, issue);
    expect(link.site).toBe('GitLab');
    expect(link.url.startsWith('https://gitlab.com/malware-filter/phishing-filter/-/issues/new?')).toBe(true);
    expect(new URL(link.url).searchParams.get('issue[description]')).toBe(issue.body);
  });

  it('drops the body when the address would be too long', () => {
    const link = trackerLink(reportableList('ads-easylist')!.report, { ...issue, body: 'x'.repeat(MAX_TRACKER_URL) });
    expect(link.pasteBody).toBe(true);
    expect(link.url.length).toBeLessThan(MAX_TRACKER_URL);
  });
});

describe('browser label', () => {
  it('names common browsers', () => {
    expect(browserLabel('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36')).toBe('Chrome 143');
    expect(browserLabel('Mozilla/5.0 … Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0')).toBe('Edge 143');
    expect(browserLabel('Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0')).toBe('Firefox 146');
  });
});
