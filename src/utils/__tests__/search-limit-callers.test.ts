import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHomefeedStore } from '../../main/homefeed/store';
import { collectHomefeedSnapshot, type HomefeedCollectorDeps } from '../../main/homefeed/collector';
import { fetchHomefeedNewsResponse } from '../../main/homefeed/sources';
import { newsTitlesFor } from '../../main/handlers/daily-pick-hybrid';
import { createRealToolDeps } from '../../main/assistant-tool-runner';
import { measureFreshness } from '../pro-hunter-v12/freshness-measure';
import { getNaverRankingKeywords } from '../naver-datalab-api';
import { firstThirtyPages, openApiRankPages } from '../open-api-rank-pages';
import { estimateFromDocumentTotal } from '../../main/premiumFeatures';
import { renderLewordProWeb } from '../../../apps/api/src/pro-web-site';
import { ApiHubQuotaExhaustedError } from '../naver-api-hub-pool';
import { at, settings } from './homefeed-fixtures';

vi.mock('electron', () => ({ app: undefined, ipcMain: undefined, BrowserWindow: undefined, shell: {}, safeStorage: undefined }));
vi.mock('../licenseManager', () => ({}));
vi.mock('../environment-manager', () => {
  const config = { naverClientId: 'open-id', naverClientSecret: 'open-secret' };
  return { EnvironmentManager: { getInstance: () => ({ getConfig: () => config }) } };
});

const KEEP = { ...process.env };
const AFTER = '2020-01-01T00:00:00+09:00';
const BEFORE = '2100-01-01T00:00:00+09:00';

/** Every search answers with a full page and `total`; page N starts at item `start`. */
function stubSearch(total: number) {
  vi.stubGlobal('fetch', async (input: string) => {
    const start = Number(new URL(String(input)).searchParams.get('start') || 1);
    const items = Array.from({ length: 20 }, (_, i) => ({
      title: `제목 ${start + i}`, link: `https://n.example.com/${start + i}`,
      pubDate: new Date(Date.UTC(2026, 0, 1) + (start + i) * 60_000).toUTCString(),
    }));
    return { ok: true, status: 200, statusText: 'OK', text: async () => '', json: async () => ({ total, items }) };
  });
}
const limits = (from: string) => { process.env['LEWORD_SEARCH_LIMITS_FROM'] = from; };

beforeEach(() => {
  Object.assign(process.env, { NAVER_APIHUB_KEY_ID: '', NAVER_APIHUB_KEY: '', NAVER_APIHUB_KEY_POOL: '', NAVER_OPENAPI_KEY_POOL: '' });
  limits(AFTER);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  process.env = { ...KEEP };
});

describe('A. callers that asked sort=date', () => {
  it('the homefeed news keeps to one key once the limits are in force, and changes keys only before that', async () => {
    const seen: string[] = [];
    const hubFetch = (async () => { throw new ApiHubQuotaExhaustedError(1); }) as typeof fetch;
    const openFetch = (async (url: string) => { seen.push(url); return new Response('{}'); }) as unknown as typeof fetch;
    const url = 'https://openapi.naver.com/v1/search/news.json?query=a&display=100&sort=date';
    const ask = () => fetchHomefeedNewsResponse(url, { clientId: 'i', clientSecret: 's' }, { hubFetch, openFetch });
    await expect(ask()).rejects.toThrow(ApiHubQuotaExhaustedError);
    expect(seen).toEqual([]);
    limits(BEFORE);
    await ask();
    expect(seen).toEqual([url]);
  });

  it('assistant news and daily-pick titles put the newest items first', async () => {
    stubSearch(200);
    const news = await (await createRealToolDeps()).news('말');
    expect(news).toHaveLength(8);
    expect(news[0].title).toBe('제목 20');
    expect((await newsTitlesFor(['말'])).get('말')).toEqual(['제목 20', '제목 19', '제목 18']);
  });

  it('freshness asks for one page inside the limits, with the query in the address', async () => {
    const axios = (await import('axios')).default;
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { items: [] } } as never);
    await measureFreshness('새 말', { naverClientId: 'i', naverClientSecret: 's' });
    const call = get.mock.calls.find((c) => String(c[0]).includes('blog'))!;
    expect(String(call[0])).toContain('query=%EC%83%88%20%EB%A7%90&display=20&sort=sim');
    expect((call[1] as any).params).toBeUndefined();
  });

  it.each(['main/homefeed/sources.ts', 'main/assistant-tool-runner.ts', 'main/handlers/topic-briefs-local.ts',
    'main/handlers/daily-pick-hybrid.ts', 'utils/naver-datalab-api.ts'])('%s reads recent items through fetchNewestItems', (file) => {
    expect(fs.readFileSync(path.join(__dirname, '../..', file), 'utf8')).toMatch(/fetchNewestItems\(/);
  });

  async function collect(total: number, blogCount: number | null, capped: boolean) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'limit-callers-'));
    let display = 0;
    const deps: HomefeedCollectorDeps = {
      fetchSignalBz: async () => [{ rank: 1, keyword: '서울 시내버스 타결' }],
      fetchHotLanes: async () => ({}),
      hasNaverKeys: () => true,
      fetchNews: async (_keyword, wanted) => { display = wanted; return { total, items: [] }; },
      fetchBlogDocCount: async () => blogCount,
      isBlogDocCountCapped: () => capped,
      fetchIssueBoard: async () => ({ publishedAt: null, issues: [] }),
      resolveOgImage: async () => null,
      now: () => Date.parse(at(0)),
    };
    const { snapshot } = await collectHomefeedSnapshot(createHomefeedStore(dir), settings(), deps);
    fs.rmSync(dir, { recursive: true, force: true });
    return { display, row: snapshot.issues[0], blog: snapshot.sources.find((s) => s.name === 'naver-blog')! };
  }

  it('the homefeed round asks for one page of 20, keeps "200 or more" unknown and does not call it a failure', async () => {
    const after = await collect(200, null, true);
    expect(after.display).toBe(20);
    expect(after.row.newsTotal).toBeNull();
    expect(after.row.blogDocCount).toBeNull();
    expect(after.blog.ok).toBe(true);
    expect((await collect(150, null, false)).blog.ok).toBe(false);
    limits(BEFORE);
    const before = await collect(505000, 1234, false);
    expect(before.display).toBe(100);
    expect(before.row.newsTotal).toBe(505000);
  });
});

describe('B. callers that read total', () => {
  it('derives no rank or volume from "200 or more"', () => {
    expect(estimateFromDocumentTotal(200)).toBeNull();
    expect(estimateFromDocumentTotal(100)).toEqual({ rank: 5, searchVolume: 350 });
    limits(BEFORE);
    expect(estimateFromDocumentTotal(1000)).toEqual({ rank: 30, searchVolume: 3500 });
  });

  it('does not add capped totals up into a search volume', async () => {
    stubSearch(200);
    vi.useFakeTimers();
    const pending = getNaverRankingKeywords({ clientId: 'i', clientSecret: 's' });
    await vi.runAllTimersAsync();
    const rows = await pending;
    expect(rows).toHaveLength(10);
    expect(rows.every((row) => row.searchVolume === undefined && row.changeRate === null)).toBe(true);
  });

  it('walks the open-API rank in pages the limits allow', () => {
    expect(openApiRankPages()).toEqual({ pageSize: 20, depth: 200, starts: [1, 21, 41, 61, 81, 101, 121, 141, 161, 181] });
    limits(BEFORE);
    expect(openApiRankPages()).toEqual({ pageSize: 100, depth: 500, starts: [1, 101, 201, 301, 401] });
  });

  it('the pro web page treats a total of 200 as unmeasured from the date on', async () => {
    const html = renderLewordProWeb();
    const start = html.indexOf('async function fetchBrowserNaverBlogDocumentCount');
    const source = html.slice(start, html.indexOf('async function fetchBrowserDocumentCounts'));
    const count = async (total: number, nowMs: number) => new Function('browserLocalApiSettingsState', 'normalizeBrowserBlogBroadQuery', 'fetch', 'Date',
      `${source}; return fetchBrowserNaverBlogDocumentCount('말');`)(
      () => ({ openApiReady: true, settings: {} }), (k: string) => k,
      async () => ({ ok: true, json: async () => ({ total }) }),
      class extends Date { static now() { return nowMs; } });
    const after = Date.parse('2027-01-26T00:00:00+09:00');
    expect(await count(200, after)).toBeNull();
    expect((await count(199, after))?.total).toBe(199);
    expect((await count(200, Date.parse('2027-01-24T00:00:00+09:00')))?.total).toBe(200);
  });
});

it('the first 30 results take two calls once a call answers 20 at most', () => {
  expect(firstThirtyPages()).toEqual([{ display: 20, start: 1 }, { display: 20, start: 21 }]);
  limits(BEFORE);
  expect(firstThirtyPages()).toEqual([{ display: 30, start: 1 }]);
});
