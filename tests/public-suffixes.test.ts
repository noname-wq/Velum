import { expect, it } from 'vitest';
import { siteOf } from '@/src/engine/dnr-match';
import { trackerKey } from '@/src/engine/insights-core';
import { usePublicSuffixes } from '@/src/engine/public-suffixes';
import { prepareRequest } from '@/src/engine/webrequest-core';
import { ENTITIES } from '@/src/lists/entities';

usePublicSuffixes();

it('tells sites under regional and shared-hosting suffixes apart', () => {
  expect(siteOf('www.shop.kyiv.ua')).toBe('shop.kyiv.ua');
  expect(siteOf('a.news.lviv.ua')).toBe('news.lviv.ua');
  expect(siteOf('www.club.me.uk')).toBe('club.me.uk');
  expect(siteOf('alice.github.io')).not.toBe(siteOf('bob.github.io'));
  expect(siteOf('a.b.example.co.uk')).toBe('example.co.uk');
});

it('keeps addresses, single labels and suffixes as they are', () => {
  for (const host of ['10.0.0.1', '[::1]', 'localhost', 'github.io']) expect(siteOf(host)).toBe(host);
});

it('decides third-party requests in the Firefox engine', () => {
  const thirdParty = (url: string, documentUrl: string) => prepareRequest({ url, type: 'script', documentUrl })!.thirdParty;
  expect(thirdParty('https://ads.kyiv.ua/x.js', 'https://news.kyiv.ua/')).toBe(true);
  expect(thirdParty('https://cdn.news.kyiv.ua/x.js', 'https://news.kyiv.ua/')).toBe(false);
});

it('still files the domains of the company map under their owners', () => {
  for (const e of ENTITIES) for (const d of e.domains) expect(trackerKey(`x.${d}`), e.name).toBe(d);
});
