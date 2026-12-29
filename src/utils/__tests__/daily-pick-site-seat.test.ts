import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '.' }, ipcMain: undefined, BrowserWindow: undefined, shell: {}, safeStorage: undefined }));
import { gateWithStats, selectPicks, type Candidate, type Gated } from '../../main/handlers/daily-pick';
import { parsePublishedSeats, seatKey, seatPlace } from '../published-seats';

const NOW = Date.now();
const at = new Date(NOW - 3_600_000).toISOString();
const seats = parsePublishedSeats({ schemaVersion: 1, seats: {
  작은: { seat: 'narrow', week: 2, small: { age: 2, visitors: 40 }, newest: 2, at }, 열린: { seat: 'open', week: 4, small: null, newest: 1, at }, 닫힌: { seat: 'shut', week: 0, small: null, newest: 90, at },
} }, NOW);
const place = (keyword: string) => seatPlace(seats.get(seatKey(keyword)));
const candidate = (keyword: string, searchVolume = 1000): Candidate => ({ keyword, source: '추천키워드', topic: '', searchVolume, documentCount: 100, facing: null, vacancy: null, titles: [], related: [], why: '', facts: [] });
const gated = (keyword: string): Gated => ({ candidate: candidate(keyword), fitReason: '', myTopic: false });
const verdict = (keyword: string, value: string) => ({ keyword, status: 'ok', verdict: value, reason: '제목이 같은 글 5개' });

describe('the seats the site opened lead the daily pick', () => {
  it('a small blog that climbed goes first, a shut page last, whatever the search count', () => {
    const rows = [candidate('닫힌', 9000), candidate('모름', 5000), candidate('열린', 500), candidate('작은', 300)];
    expect(gateWithStats(rows, null, new Set(), place).gated.map((g) => g.candidate.keyword)).toEqual(['작은', '열린', '모름', '닫힌']);
    expect(gateWithStats(rows, null, new Set()).gated.map((g) => g.candidate.keyword)).toEqual(['닫힌', '모름', '열린', '작은']);
  });

  it('a locked page where a small blog climbed this week still gets a card, with both facts on it', () => {
    const out = selectPicks([gated('작은'), gated('열린')], [verdict('작은', '잠김'), verdict('열린', '잠김')], 5, seats);
    expect(out.picks.map((p) => [p.keyword, p.seat, p.seatReason, p.siteProof])).toEqual([['작은', '잠김', '제목이 같은 글 5개', '하루 40명 오는 블로그가 글을 쓴 지 2일 안에 첫 화면에 올렸습니다.']]);
    expect(out.rejected.map((r) => r.keyword)).toEqual(['열린']);
  });

  it('a page that answers by itself stays out even then', () => {
    expect(selectPicks([gated('작은')], [verdict('작은', '카드답')], 5, seats).picks).toEqual([]);
  });

  it('an open page keeps its place in front', () => {
    const out = selectPicks([gated('작은'), gated('모름')], [verdict('작은', '잠김'), verdict('모름', '열림')], 5, seats);
    expect(out.picks.map((p) => p.keyword)).toEqual(['모름', '작은']);
    expect(out.picks[0].siteProof).toBeUndefined();
  });
});
