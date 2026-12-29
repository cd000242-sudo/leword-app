import { describe, expect, it, vi } from 'vitest';
import { fetchNewestItems, newestItemUrls } from '../naver-newest-items';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const twin = require('../../../scripts/lib/naver-search-limits.cjs');

const BEFORE = Date.parse('2027-01-24T12:00:00+09:00');
const AFTER = Date.parse('2027-01-26T12:00:00+09:00');
const URL_100 = 'https://openapi.naver.com/v1/search/news.json?query=a%20b&display=100&sort=date';
const reply = (items: unknown[], total = 200, status = 200) => ({ ok: status === 200, status, json: async () => ({ total, items }) }) as unknown as Response;
const article = (n: number, day: number) => ({ link: `l${n}`, title: `t${n}`, pubDate: `Mon, ${String(day).padStart(2, '0')} Jan 2027 09:00:00 +0900` });

describe('newest items without sort=date', () => {
  it('sends the request as it came before the date, and keeps the order of the answer', async () => {
    const call = vi.fn(async () => reply([article(1, 3), article(2, 9)], 5000));
    const result = await fetchNewestItems(URL_100, call, BEFORE);
    expect(call.mock.calls).toEqual([[URL_100]]);
    expect(result).toMatchObject({ ok: true, total: 5000 });
    expect(result.items.map((item) => item.link)).toEqual(['l1', 'l2']);
  });

  it('asks for up to three pages of 20 afterwards', () => {
    const base = 'https://openapi.naver.com/v1/search/news.json?query=a%20b&display=20';
    expect(newestItemUrls(URL_100, AFTER)).toEqual([1, 21, 41].map((start) => `${base}&start=${start}&sort=sim`));
    expect(newestItemUrls(URL_100.replace('100', '8'), AFTER)).toEqual([`${base}&start=1&sort=sim`]);
  });

  it('plain scripts ask for the same pages', () => {
    for (const url of [URL_100, URL_100.replace('100', '30'), 'https://openapi.naver.com/v1/search/blog.json?sort=date&query=a&start=21']) {
      for (const now of [BEFORE, AFTER]) expect(twin.newestItemUrls(url, now)).toEqual(newestItemUrls(url, now));
    }
  });

  it('puts the pages together newest first, each article once, and no more than were asked for', async () => {
    const first = Array.from({ length: 20 }, (_, n) => article(n, 1 + (n % 20)));
    const call = vi.fn(async (url: string) => reply(url.includes('start=1&') ? first : [first[0], article(50, 25)]));
    const result = await fetchNewestItems(URL_100, call, AFTER);
    expect(call).toHaveBeenCalledTimes(2);
    expect(result.items).toHaveLength(21);
    expect(result.items[0].link).toBe('l50');
    expect((await fetchNewestItems(URL_100.replace('100', '8'), async () => reply(first), AFTER)).items).toHaveLength(8);
  });

  it('fails when the first page fails, and keeps what it has when a later one does', async () => {
    expect(await fetchNewestItems(URL_100, async () => reply([], 0, 429), AFTER)).toEqual({ ok: false, status: 429, total: null, items: [] });
    const first = Array.from({ length: 20 }, (_, n) => article(n, 5));
    const result = await fetchNewestItems(URL_100, async (url) => (url.includes('start=1&') ? reply(first) : reply([], 0, 500)), AFTER);
    expect(result).toMatchObject({ ok: true });
    expect(result.items).toHaveLength(20);
  });
});
