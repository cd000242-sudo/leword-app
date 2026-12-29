import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const home = vi.hoisted(() => ({ dir: '' }));
const feed = vi.hoisted(() => ({ items: [] as Array<{ url: string; title: string; at: string }> }));
vi.mock('electron', () => ({ app: { getPath: () => home.dir }, ipcMain: { listenerCount: () => 1, handle: () => {} }, BrowserWindow: undefined, shell: {}, safeStorage: undefined }));
vi.mock('axios', () => ({ default: { get: async () => ({ status: 200, data: `<rss><channel>${feed.items.map(({ url, title, at }) => `<item><title>${title}</title><link>${url}</link><pubDate>${new Date(at).toUTCString()}</pubDate></item>`).join('')}</channel></rss>` }) } }));

const NOW = Date.parse('2026-12-29T09:00:00Z');
const DAY = 86_400_000;
const MINE = 'https://blog.naver.com/me/224000000001';
const tracked = () => JSON.parse(fs.readFileSync(path.join(home.dir, 'exposure-tracking', 'tracked.json'), 'utf8'));
const save = (name: string, data: unknown) => {
  const file = path.join(home.dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
};
let asked: string[] = [];
let page = '';
let boards = true;

// The first import compiles the handlers and may take longer than one test is allowed on a busy PC.
beforeAll(async () => { await import('../../main/handlers/own-results'); }, 60_000);
beforeEach(() => {
  vi.resetModules();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  home.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-results-'));
  save('exposure-tracking/config.json', { rssUrl: 'https://rss.blog.naver.com/me.xml' });
  asked = []; boards = true; page = '<li data-url="https://blog.naver.com/x/1"></li><li data-url="' + MINE + '"></li>';
  feed.items = [{ url: MINE + '?fromRss=true', title: '폐가전 수거 신청 방법', at: '2026-12-29T01:00:00Z' }];
  vi.stubGlobal('fetch', async (input: string) => {
    asked.push(String(input).split('?t=')[0]);
    if (input.includes('search.naver.com')) return { ok: true, text: async () => page };
    if (input.includes('seat-now')) return { ok: true, json: async () => ({ schemaVersion: 1, seats: { '폐가전 수거 신청': { seat: 'narrow', week: 1, newest: 2, small: { age: 2, visitors: 40 }, at: '2026-12-28T20:00:00Z' } } }) };
    if (input.includes('2026-12-28')) return { ok: boards, json: async () => ({ topics: [{ topic: '음식', rows: [{ keyword: '김장 양념 비율', searchVolume: 900, documentCount: 300 }] }] }) };
    return { ok: boards, json: async () => ({ topics: [{ topic: '생활', rows: [{ keyword: '폐가전 수거 신청', searchVolume: 1780, documentCount: 1178 }] }] }) };
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); fs.rmSync(home.dir, { recursive: true, force: true }); });

describe('one round', () => {
  it('finds the new post by itself and keeps the facts of that day', async () => {
    const { refreshOwnResults } = await import('../../main/handlers/own-results');
    expect(await refreshOwnResults({ now: NOW })).toEqual({ ran: true, added: 1, checked: 0 });
    expect(tracked()).toMatchObject([{ keyword: '폐가전 수거 신청', postUrl: MINE, category: 'leword-pick', pick: { source: '추천키워드', searchVolume: 1780, documentCount: 1178, seat: '작은 블로그가 오른 자리' } }]);
    expect(asked).toContain('https://leaderspro.kr/data/today-picks-archive/2026-12-29.json');
    expect(asked.some((url) => url.includes('search.naver.com'))).toBe(false);
  });

  it('a morning post may come from the board of the evening before', async () => {
    feed.items = [{ url: MINE, title: '김장 양념 비율 10포기 기준', at: '2026-12-28T22:00:00Z' }];
    const { refreshOwnResults } = await import('../../main/handlers/own-results');
    await refreshOwnResults({ now: NOW });
    expect(tracked()).toMatchObject([{ keyword: '김장 양념 비율', pick: { seat: null } }]);
  });

  it('runs once in six hours, and a post is looked at once', async () => {
    const { refreshOwnResults } = await import('../../main/handlers/own-results');
    await refreshOwnResults({ now: NOW });
    asked = [];
    expect((await refreshOwnResults({ now: NOW + 5 * 3_600_000 })).ran).toBe(false);
    expect((await refreshOwnResults({ force: true, now: NOW + 5 * 3_600_000 })).added).toBe(0);
    expect(asked).toEqual([]);
    expect(tracked()).toHaveLength(1);
  });

  it('a day whose board could not be read is tried again, not written off', async () => {
    const { refreshOwnResults } = await import('../../main/handlers/own-results');
    boards = false;
    expect((await refreshOwnResults({ now: NOW })).added).toBe(0);
    boards = true;
    expect((await refreshOwnResults({ now: NOW + 7 * 3_600_000 })).added).toBe(1);
  });
});

describe('one post counts once', () => {
  const mine = (keyword: string) => ({ keyword, postUrl: MINE, category: 'leword-pick', pick: { source: '오늘 쓸 한 편', searchVolume: 90, documentCount: 10, seat: '열림', facing: 0, measuredAt: '' } });

  it('a post entered by hand is not added again with the word the app would guess', async () => {
    save('exposure-tracking/tracked.json', [{ ...mine('무료 수거'), registeredAt: '2026-12-29T02:00:00Z', history: [] }]);
    const { refreshOwnResults } = await import('../../main/handlers/own-results');
    expect((await refreshOwnResults({ now: NOW })).added).toBe(0);
    expect(tracked().map((row: any) => row.keyword)).toEqual(['무료 수거']);
  });

  it('a word entered by hand takes the place of the guess and keeps the day of the post', async () => {
    const { refreshOwnResults } = await import('../../main/handlers/own-results');
    const { addTrackedPost } = await import('../../main/handlers/exposure-tracking');
    await refreshOwnResults({ now: NOW });
    expect(addTrackedPost(mine('무료 수거')).success).toBe(true);
    expect(tracked()).toMatchObject([{ keyword: '무료 수거', postedAt: '2026-12-29T01:00:00.000Z' }]);
    expect(addTrackedPost(mine('무료 수거')).success).toBe(false);
  });

  it('a golden word counts for a post of the days it was on the board, not for an older one', async () => {
    save('preemption-board/board.json', { publishedAt: '2026-12-29T02:00:00Z', rows: [{ keyword: '전기매트 세탁', searchVolume: 700, documentCount: 90 }] });
    feed.items = [{ url: MINE, title: '전기매트 세탁 방법', at: '2026-12-29T03:00:00Z' }, { url: 'https://blog.naver.com/me/224000000009', title: '전기매트 세탁 해 보니', at: '2026-12-25T03:00:00Z' }];
    const { refreshOwnResults } = await import('../../main/handlers/own-results');
    await refreshOwnResults({ now: NOW });
    expect(tracked()).toMatchObject([{ postUrl: MINE, pick: { source: '황금키워드' } }]);
  });
});

describe('ranks', () => {
  const row = (no: number, days: number) => ({ keyword: `말 ${no}`, postUrl: no ? `https://blog.naver.com/me/22400000000${no}` : MINE, postTitle: '', category: 'leword-pick', registeredAt: new Date(NOW - days * DAY).toISOString(), history: [] });

  it('a week later the rank on the blog tab is read and kept', async () => {
    feed.items = [];
    save('exposure-tracking/tracked.json', [row(0, 8), row(2, 3)]);
    const { refreshOwnResults } = await import('../../main/handlers/own-results');
    expect(await refreshOwnResults({ now: NOW })).toMatchObject({ checked: 1 });
    expect(tracked()[0].history).toMatchObject([{ rank: 2, inTop10: true, inTop30: true }]);
    expect(tracked()[1].history).toEqual([]);
    expect(asked.filter((url) => url.includes('search.naver.com'))).toHaveLength(1);
  });

  it('looking for posts at the press of a button does not put off the ranks', async () => {
    feed.items = [];
    save('exposure-tracking/tracked.json', [row(0, 8)]);
    const { refreshOwnResults } = await import('../../main/handlers/own-results');
    expect(await refreshOwnResults({ force: true, ranks: false, now: NOW })).toMatchObject({ checked: 0 });
    expect(await refreshOwnResults({ now: NOW + 60_000 })).toMatchObject({ checked: 1 });
  });

  it('a page that cannot be read ends the round and is not kept as "not found"', async () => {
    feed.items = [];
    page = '<html></html>';
    save('exposure-tracking/tracked.json', [row(0, 8), row(2, 9)]);
    const { refreshOwnResults } = await import('../../main/handlers/own-results');
    expect(await refreshOwnResults({ now: NOW })).toMatchObject({ checked: 0 });
    expect(tracked().every(({ history }: any) => history.length === 0)).toBe(true);
    expect(asked.filter((url) => url.includes('search.naver.com'))).toHaveLength(1);
    // The post that failed waits behind the others in the next round.
    page = '<li data-url="' + MINE + '"></li>';
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 2_000 });
    expect(await refreshOwnResults({ now: NOW + 7 * 3_600_000 })).toMatchObject({ checked: 2 });
    vi.useRealTimers();
    expect(asked.filter((url) => url.includes('search.naver.com')).map((url) => decodeURIComponent(url).slice(-3))).toEqual(['말 2', '말 0', '말 2']);
  });
});
