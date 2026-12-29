import { afterEach, describe, expect, it } from 'vitest';
import * as limits from '../naver-search-limits';

const twin = require('../../../scripts/lib/naver-search-limits.cjs');
const BEFORE = Date.parse('2027-01-24T23:59:59+09:00');
const AFTER = Date.parse('2027-01-25T16:00:00+09:00');
const OPEN = 'https://openapi.naver.com/v1/search';
const HUB = 'https://naverapihub.apigw.ntruss.com/search/v1';

afterEach(() => { delete process.env['LEWORD_SEARCH_LIMITS_FROM']; });

describe.each([['app', limits], ['scripts', twin]])('search limits from 2027-01-25 (%s)', (_name, it2) => {
  it('leaves every request alone before the date', () => {
    const url = `${OPEN}/news.json?query=%EB%89%B4%EC%8A%A4&display=100&start=401&sort=date`;
    expect(it2.withinSearchLimits(url, BEFORE)).toBe(url);
  });

  it('asks for no more than 20 items, start 181 and no newest-first order afterwards, on both roads', () => {
    expect(it2.withinSearchLimits(`${OPEN}/news.json?query=a%20b&display=100&start=401&sort=date`, AFTER))
      .toBe(`${OPEN}/news.json?query=a%20b&display=20&start=181&sort=sim`);
    expect(it2.withinSearchLimits(`${HUB}/blog?query=a&display=30`, AFTER)).toBe(`${HUB}/blog?query=a&display=20`);
  });

  it('does not touch small requests, words that look like parameters, local search or DataLab', () => {
    for (const url of [
      `${HUB}/blog?query=display%3D100&display=10`,
      `${HUB}/kin?query=a&display=20&sort=point`,
      `${OPEN}/local.json?query=a&display=5&sort=comment`,
      'https://openapi.naver.com/v1/datalab/search',
      'https://m.search.naver.com/search.naver?query=a&start=401',
    ]) expect(it2.withinSearchLimits(url, AFTER)).toBe(url);
  });

  it('reads a total of 200 as "200 or more" only from the date on', () => {
    expect([it2.isTotalCapped(200, BEFORE), it2.isTotalCapped(200, AFTER), it2.isTotalCapped(199, AFTER), it2.isTotalCapped(null, AFTER)])
      .toEqual([false, true, false, false]);
  });

  it('can be moved to rehearse the new rules', () => {
    process.env['LEWORD_SEARCH_LIMITS_FROM'] = '2026-12-01T00:00:00+09:00';
    expect(it2.searchLimitsApply(BEFORE)).toBe(true);
  });

  it('puts the newest first by the date on the item', () => {
    const items = [{ postdate: '20270120' }, { pubDate: 'Mon, 25 Jan 2027 09:00:00 +0900' }, {}, { postdate: '20270124' }];
    expect(it2.newestFirst(items)).toEqual([items[1], items[3], items[0], items[2]]);
  });
});

describe('one job\'s share of the 5,000 daily searches', () => {
  const SEARCH = `${OPEN}/blog.json?query=a&display=10`;
  afterEach(() => { delete process.env['LEWORD_SEARCH_CALL_CEILING']; limits.resetSearchCallCeiling(); });
  it('stops at the ceiling, but only for searches, only from the date on, and only when a job states one', () => {
    expect(Array.from({ length: 5 }, () => limits.searchCallAllowed(SEARCH, AFTER))).toEqual([true, true, true, true, true]);
    process.env['LEWORD_SEARCH_CALL_CEILING'] = '2';
    expect(Array.from({ length: 3 }, () => limits.searchCallAllowed(SEARCH, BEFORE))).toEqual([true, true, true]);
    expect(limits.searchCallAllowed('https://openapi.naver.com/v1/datalab/search', AFTER)).toBe(true);
    expect(Array.from({ length: 3 }, () => limits.searchCallAllowed(SEARCH, AFTER))).toEqual([true, true, false]);
  });
});
