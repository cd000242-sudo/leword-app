import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const KEEP = { ...process.env };
const config = { clientId: 'open-id', clientSecret: 'open-secret' };
let dir = '';
let asked: string[] = [];

async function load(total: number) {
  vi.resetModules();
  asked = [];
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(String(url));
    return { ok: true, status: 200, statusText: 'OK', text: async () => '', json: async () => ({ total, items: [{ title: '제목', postdate: '20270125' }] }) };
  });
  return import('../naver-blog-api');
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'total-cap-'));
  const ledger = path.join(dir, 'doc-ledger.json');
  const day = Number(new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10).replace(/-/g, ''));
  fs.writeFileSync(ledger, JSON.stringify({ schemaVersion: 1, words: { 엔진오일교체주기: [505299, day] } }));
  Object.assign(process.env, {
    APPDATA: dir, LEWORD_DOC_LEDGER_FILE: ledger, LEWORD_NAVER_DOCUMENT_COUNT_CACHE_FILE: path.join(dir, 'cache.json'),
    LEWORD_NAVER_OPENAPI_QUOTA_STATE_FILE: path.join(dir, 'quota.json'), LEWORD_SEARCH_LIMITS_FROM: '2020-01-01T00:00:00+09:00',
    NAVER_OPENAPI_KEY_POOL: 'second-id:second-secret', NAVER_APIHUB_KEY_ID: '', NAVER_APIHUB_KEY: '', NAVER_APIHUB_KEY_POOL: '',
  });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  process.env = { ...KEEP };
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('document counts once NAVER stops at 200', () => {
  it('reads a known big word from the ledger without a call, with the day it was measured', async () => {
    const api = await load(200);
    expect(await api.getNaverBlogDocumentCount('엔진오일 교체주기', { config, forceFresh: true })).toBe(505299);
    expect(asked).toEqual([]);
    const evidence = api.peekCachedNaverBlogDocumentCountMeasurement('엔진오일 교체주기');
    expect(evidence?.total).toBe(505299);
    expect(Date.now() - evidence!.measuredAtMs).toBeGreaterThan(86_400_000);
  });

  it('never turns "200 or more" into a count, and asks only once', async () => {
    const api = await load(200);
    expect(await api.getNaverBlogDocumentCount('새로 뜬 말', { config })).toBeNull();
    expect(await api.getNaverBlogDocumentCount('새로 뜬 말', { config, forceFresh: true })).toBeNull();
    expect(asked).toHaveLength(1);
    expect(api.isDocumentCountCapped('새로 뜬 말')).toBe(true);
    expect(api.peekCachedNaverBlogDocumentCountMeasurement('새로 뜬 말')).toBeNull();
    expect(api.takeRecentBlogTitles('새로 뜬 말')).toEqual(['제목']);
  });

  it('keeps a real count below 200', async () => {
    const api = await load(199);
    expect(await api.getNaverBlogDocumentCount('작은 말', { config })).toBe(199);
    expect(api.isDocumentCountCapped('작은 말')).toBe(false);
  });

  it('uses the owner\'s own key only, not a pool', async () => {
    const api = await load(1);
    expect(api.getNaverBlogOpenApiCredentials(config).map((item) => item.clientId)).toEqual(['open-id']);
    process.env['LEWORD_SEARCH_LIMITS_FROM'] = '2100-01-01T00:00:00+09:00';
    expect(api.getNaverBlogOpenApiCredentials(config)).toHaveLength(2);
  });

  it('does not scrape a number for a word NAVER only calls "200 or more"', async () => {
    await load(200);
    const axios = (await import('axios')).default;
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ data: '블로그 검색결과 약 1,234건' } as never);
    const { measureDocumentCount } = await import('../measure-dc');
    expect(await measureDocumentCount('새로 뜬 말')).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  it('counts as before while the limits are not in force', async () => {
    process.env['LEWORD_SEARCH_LIMITS_FROM'] = '2100-01-01T00:00:00+09:00';
    const api = await load(505000);
    expect(await api.getNaverBlogDocumentCount('엔진오일 교체주기', { config })).toBe(505000);
    expect(asked).toHaveLength(1);
  });
});

describe('the 15-minute rule of the analyzer', () => {
  const metric = (documentCount: number, ageDays: number) => ({
    keyword: '전세 대출 금리', totalSearchVolume: 1200, documentCount, documentCountSource: 'naver-api', documentCountConfidence: 'high',
    documentCountQueryMode: 'broad', documentCountQueryKey: '전세 대출 금리', isDocumentCountEstimated: false,
    documentCountMeasuredAt: new Date(Date.now() - ageDays * 86_400_000).toISOString(),
  });

  it('accepts a ledger count once it cannot be measured again, and nothing else that is old', async () => {
    await load(200);
    const { hasFreshCanonicalDocumentCountMeasurement: isFresh } = await import('../../mobile/keyword-ai-judge');
    expect(isFresh(metric(9000, 10) as never)).toBe(true);
    expect(isFresh(metric(150, 10) as never)).toBe(false);
    process.env['LEWORD_SEARCH_LIMITS_FROM'] = '2100-01-01T00:00:00+09:00';
    expect(isFresh(metric(9000, 10) as never)).toBe(false);
  });
});
