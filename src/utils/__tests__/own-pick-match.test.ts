import { describe, expect, it } from 'vitest';
import { summarizeProof, type TrackedLike } from '../leword-proof';
import { duePicks, matchOwnPick, recentPosts, titleCarries, type BoardWord } from '../own-pick-match';
import { parsePublishedSeats } from '../published-seats';

const NOW = Date.parse('2026-12-29T09:00:00Z');
const DAY = 86_400_000;
const iso = (days: number) => new Date(NOW - days * DAY).toISOString();
const word = (keyword: string, searchVolume = 1000): BoardWord => ({ keyword, source: '추천키워드', searchVolume, documentCount: 200, measuredAt: iso(1) });
const post = (title: string, days = 0.5) => ({ url: `https://blog.naver.com/me/2240000000${title.length}?fromRss=true&trackingCode=rss`, title, publishedAt: iso(days) });

describe('a post belongs to a word only when its title carries the whole word', () => {
  it('with or without spaces, in any order', () => {
    expect(titleCarries('폐가전 수거 신청', '폐가전수거 신청 방법, 전화 말고 이렇게')).toBe(true);
    expect(titleCarries('etf 수수료', '수수료 싼 ETF 고르기')).toBe(true);
  });
  it('not for a part of it, and not for one short word', () => {
    expect(titleCarries('폐가전 수거 신청', '폐가전 버리는 곳')).toBe(false);
    expect(titleCarries('영화', '주말에 본 영화')).toBe(false);
    expect(titleCarries('a b 방법', '방법 a b')).toBe(false);
  });
  it('the longest word wins: it says most precisely what the post is for', () => {
    const pick = matchOwnPick(post('폐가전 수거 신청 방법'), [word('폐가전 수거'), word('폐가전 수거 신청')], new Map());
    expect(pick!.keyword).toBe('폐가전 수거 신청');
    expect(pick!.pick).toMatchObject({ source: '추천키워드', searchVolume: 1000, documentCount: 200, seat: null });
    expect(matchOwnPick(post('김장 양념 비율'), [word('폐가전 수거')], new Map())).toBeNull();
  });
});

describe('the seat is the one from before the post, not one the post may have changed', () => {
  const seats = (hours: number) => parsePublishedSeats({ schemaVersion: 1, seats: { '폐가전 수거': { seat: 'open', week: 2, small: null, newest: 1, at: new Date(NOW - hours * 3_600_000).toISOString() } } }, NOW);
  it('kept when the page was opened before the post', () => {
    expect(matchOwnPick(post('폐가전 수거 신청', 0.5), [word('폐가전 수거')], seats(20))!.pick.seat).toBe('새 글 자리 있음');
  });
  it('dropped when it was opened after the post, even by an hour: the post itself may be on it', () => {
    expect(matchOwnPick(post('폐가전 수거 신청', 0.5), [word('폐가전 수거')], seats(11))!.pick.seat).toBeNull();
    expect(matchOwnPick(post('폐가전 수거 신청', 4), [word('폐가전 수거')], seats(2))!.pick.seat).toBeNull();
  });
});

it('only new posts of the last six days are looked at, each once', () => {
  const posts = [post('하나', 1), post('두울이', 5), post('세에엣이', 7)];
  expect(recentPosts(posts, { [posts[0].url]: iso(0) }, NOW).map(({ title }) => title)).toEqual(['두울이']);
});

describe('ranks are read after one, two and four weeks', () => {
  const row = (keyword: string, days: number, checks: number[] = [], category = 'leword-pick'): TrackedLike => ({ keyword, category, registeredAt: iso(days), history: checks.map((ago) => ({ checkedAt: iso(ago), rank: null })) });
  it('due once for each of the three days, the longest waiting first', () => {
    const rows = [row('six days', 6), row('a week', 8), row('read since', 8, [0.5]), row('second week', 20, [12]), row('all read', 40, [5]), row('not ours', 30, [], 'title-measured')];
    expect(duePicks(rows, NOW).map(({ keyword }) => keyword)).toEqual(['second week', 'a week']);
  });
  it('a post that is not up yet in its first week has not lost', () => {
    const early = summarizeProof([row('early', 3, [1])]);
    expect([early.measured, early.pending]).toEqual([0, 1]);
    expect(summarizeProof([row('late', 9, [1])]).measured).toBe(1);
  });
  it('an early win waits for its week too, or only the winners would be counted at first', () => {
    const up = { ...row('up', 3), history: [{ checkedAt: iso(1), rank: 4 }] };
    expect(summarizeProof([up])).toMatchObject({ measured: 0, won: 0, pending: 1 });
    expect(summarizeProof([{ ...up, registeredAt: iso(9) }])).toMatchObject({ measured: 1, won: 1, pending: 0 });
  });
  it('the weeks count from the post, not from the day the app found it', () => {
    const found = { ...row('found late', 3), postedAt: iso(8) };
    expect(duePicks([found], NOW)).toHaveLength(1);
    expect(summarizeProof([{ ...found, history: [{ checkedAt: iso(0.5), rank: null }] }])).toMatchObject({ measured: 1, won: 0 });
  });
});

it('results are counted for each kind of seat, without a rate under five', () => {
  const won = (seat: string, rank: number | null): TrackedLike => ({ keyword: seat + rank, category: 'leword-pick', registeredAt: iso(10), history: [{ checkedAt: iso(1), rank }], pick: { source: 's', searchVolume: null, documentCount: null, seat, facing: null, measuredAt: '' } });
  const proof = summarizeProof([won('자리 좁음', 3), ...[1, 2, 3, 40, null].map((rank) => won('새 글 자리 있음', rank))]);
  expect(proof.bySeat).toEqual([
    { seat: '새 글 자리 있음', tracked: 5, measured: 5, won: 3, rate: 0.6 },
    { seat: '자리 좁음', tracked: 1, measured: 1, won: 1, rate: null },
  ]);
});
