import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyzeKeywordCompetition } from '../keyword-competition/competition-analyzer';
import { KeywordStorage, hasFreshCanonicalStoredDocumentCount, storedDocumentCountBroadQueryKey } from '../mass-collection/keyword-storage';
import { hasFreshCanonicalNaverDocumentCount } from '../naver-datalab-api';
import { findUltimateNicheKeywords } from '../ultimate-niche-finder';
import { analyzeKeyword, isEarlyBirdCandidate, setProApiCacheEntry } from '../pro-traffic-keyword-hunter';
import { compareSmartBlockMetrics } from '../naver-smart-block-extractor';

vi.mock('../naver-blog-api', async (actual) => ({
  ...(await actual<typeof import('../naver-blog-api')>()),
  getNaverBlogDocumentCount: async () => null,
}));
vi.mock('../naver-searchad-api', async (actual) => ({
  ...(await actual<typeof import('../naver-searchad-api')>()),
  getNaverSearchAdKeywordVolume: async () => [{ keyword: '말', totalSearchVolume: 5000 }],
}));
vi.mock('electron', () => ({ app: undefined, ipcMain: undefined, BrowserWindow: undefined, shell: {}, safeStorage: undefined }));
vi.mock('../environment-manager', () => {
  const config = { naverClientId: 'i', naverClientSecret: 's' };
  return { EnvironmentManager: { getInstance: () => ({ getConfig: () => config }) } };
});
vi.mock('../keyword-competition/naver-search-crawler', () => ({
  crawlNaverSearch: async () => ({ popularItems: [] }), crawlMultiplePostContents: async () => [], closeBrowser: async () => {},
}));
vi.mock('../keyword-competition/keyword-recommender', () => ({
  collectRelatedKeywords: async () => ['말 추천'], getEasierKeywords: async () => [{ keyword: '말 추천', publishVolume: 0 }],
}));
vi.mock('axios', () => ({ default: { get: async () => ({ data: { items: [[['실업급여 조건']]] } }), post: async () => ({ data: {} }) } }));
vi.mock('../naver-datalab-api', async (actual) => ({
  ...(await actual<typeof import('../naver-datalab-api')>()),
  getNaverKeywordSearchVolumeSeparate: async (_c: unknown, words: string[]) =>
    words.map((keyword) => ({ keyword, pcSearchVolume: 2000, mobileSearchVolume: 3000, documentCount: null })),
}));

const KEEP = { ...process.env };
afterEach(() => { vi.restoreAllMocks(); process.env = { ...KEEP }; });
const quiet = () => { for (const name of ['log', 'warn', 'error'] as const) vi.spyOn(console, name).mockImplementation(() => {}); };

describe('C. an unknown document count stays unknown', () => {
  it('competition analysis shows no 0 documents, ratio or estimates made from it', async () => {
    quiet();
    const result = await analyzeKeywordCompetition('말', { clientId: 'i', clientSecret: 's' });
    expect(result.publishVolume).toBeNull();
    expect(result.supplyDemandRatio).toBeNull();
    expect(result.easierKeywords).toEqual([]);
  });

  it('storage gives no golden ratio or high grade without a document count', async () => {
    quiet();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unknown-count-'));
    const storage = new KeywordStorage(path.join(dir, 'k.json'));
    const row = await storage.save({ keyword: '새 말', searchVolume: 5000, documentCount: null, category: 'general', source: 'test' as never });
    expect(row.goldenRatio).toBe(0);
    expect(row.grade).toBe('B');
    storage.saveNow();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('niche finder does not make up 5,000 documents', async () => {
    quiet();
    const result = await findUltimateNicheKeywords({ seeds: ['실업급여'], maxDepth: 1 });
    expect(result.keywords).toEqual([]);
  });

  it('pro hunter gives no profit bonus, high grade or early-bird flag', () => {
    quiet();
    setProApiCacheEntry('겨울 캠핑 난로 추천', { searchVolume: 5000, documentCount: null, timestamp: Date.now() } as never);
    const result = analyzeKeyword('겨울 캠핑 난로 추천', 'test', 12, 12, true);
    expect(result.documentCount).toBeNull();
    expect(result.totalScore).toBeLessThanOrEqual(30);
    expect(result.grade).toBe('C');
    expect(result.revenueEstimate.monthlyRevenue).toBe('측정 불가');
    expect(isEarlyBirdCandidate(5000, null)).toBe(false);
    expect(isEarlyBirdCandidate(5000, 100)).toBe(true);
  });

  it('smart block sorting puts unknown counts last', () => {
    const row = (documentCount: number | null) => ({ goldenRatio: 0, searchVolume: 10, documentCount });
    expect([row(null), row(900), row(5)].sort(compareSmartBlockMetrics).map((r) => r.documentCount)).toEqual([5, 900, null]);
  });

  it.each([
    ['utils/naver-datalab-api.ts', /if \(isDocumentCountCapped\(normalizeNaverBlogBroadQuery\(originalKeyword\)\)\) return null;/],
    ['main/handlers/keyword-analysis.ts', /if \(!measurement && isDocumentCountCapped\(/],
    ['main/handlers/keyword-discovery.ts', /Google 검색으로 문서수 추정[\s\S]{0,400}let docCount: number \| null = null;/],
  ])('%s keeps the rule', (file, rule) => {
    expect(fs.readFileSync(path.join(__dirname, '../..', file), 'utf8')).toMatch(rule);
  });
});

describe('ledger counts older than 15 minutes', () => {
  const now = Date.parse('2027-02-01T00:00:00+09:00');
  const count = (documentCount: number, daysOld: number) => ({
    keyword: '큰 말', documentCount, documentCountSource: 'naver-api' as const, documentCountConfidence: 'high' as const,
    documentCountQueryMode: 'broad' as const, documentCountQueryKey: storedDocumentCountBroadQueryKey('큰 말'),
    documentCountMeasuredAt: new Date(now - daysOld * 86_400_000).toISOString(), isDocumentCountEstimated: false as const,
  });

  it.each([
    ['stored keywords', (row: ReturnType<typeof count>) => hasFreshCanonicalStoredDocumentCount(row, new Date(now))],
    ['volume rows', (row: ReturnType<typeof count>) => hasFreshCanonicalNaverDocumentCount(row, now)],
  ])('%s keep a capped-size count from the date on, and only that', (_name, fresh) => {
    process.env['LEWORD_SEARCH_LIMITS_FROM'] = '2027-01-25T00:00:00+09:00';
    expect(fresh(count(505000, 30))).toBe(true);
    expect(fresh(count(150, 1))).toBe(false);
    expect(fresh(count(505000, 200))).toBe(false);
    process.env['LEWORD_SEARCH_LIMITS_FROM'] = '2100-01-01T00:00:00+09:00';
    expect(fresh(count(505000, 30))).toBe(false);
  });
});
