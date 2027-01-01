import assert from 'node:assert/strict';
import test from 'node:test';
import { daysAgo } from '../affiliate-now/page.mjs';
import { citedPosts, dayOf, pickUnread } from './cited-rules.mjs';
import { aimedThisWeek, dropUnlisted, judgeSeat, listedKeywords, pickDue, todaysWords } from './rules.mjs';

const NOW = Date.parse('2026-12-24T03:00:00Z');
const page = (...ages) => ({ read: true, posts: ages.map((age, i) => ({ kind: 'blog', age, blog: `b${i}` })), products: [] });
const at = (hoursAgo) => new Date(NOW - hoursAgo * 3_600_000).toISOString();

test('counts only posts of this week that aim at the search', () => {
  const items = [
    { title: '<b>발로란트</b> 트래커 보는 법', postdate: '20261223' },
    { title: '발로란트 새 요원', postdate: '20261223' },
    { title: '발로란트 트래커 정리', postdate: '20261210' },
  ];
  assert.equal(aimedThisWeek(items, '발로란트 트래커', NOW), 1);
  assert.equal(aimedThisWeek([], '발로란트 트래커', NOW), 0);
});

test('an empty week is "quiet" when nobody wrote and "shut" when people wrote in vain', () => {
  assert.equal(judgeSeat(page(28, 40), new Map(), 0).seat, 'quiet');
  assert.equal(judgeSeat(page(28, 40), new Map(), 3).seat, 'shut');
  assert.equal(judgeSeat(page(28, 40), new Map(), null), null);
});

test('posts of this week on the page are proof by themselves', () => {
  const seat = judgeSeat(page(1, 3, 6, 40), new Map([['b1', 120]]), null);
  assert.deepEqual(seat, { seat: 'open', blogCount: 4, week: 3, wrote: null, newest: 1, small: { age: 3, visitors: 120 } });
  assert.equal(judgeSeat(page(2, 40), new Map(), null).seat, 'narrow');
});

test('no blog post on the page at all is not an age of zero', () => {
  assert.equal(judgeSeat({ read: true, posts: [{ kind: 'cafe', age: 1, blog: null }] }, new Map(), 0).blogCount, 0);
  assert.equal(judgeSeat(page(null, 1, 20), new Map(), null).blogCount, 3);
  assert.equal(judgeSeat({ read: true, posts: [{ kind: 'cafe', age: 1, blog: null }] }, new Map(), 0).newest, null);
});

test('golden searches first, big recommended searches left out, no search twice', () => {
  const picks = { topics: [{ rows: [{ keyword: '가', tier: 'niche' }, { keyword: '나', tier: 'plain' }] }, { rows: [{ keyword: '다', tier: 'mid' }, { keyword: '라', tier: 'niche' }] }] };
  assert.deepEqual(listedKeywords({ rows: [{ keyword: '다' }] }, picks), ['다', '가', '라']);
  assert.deepEqual(listedKeywords(null, undefined), []);
});

test('never measured first, then the oldest; measured today waits', () => {
  const seats = { a: { at: at(30) }, b: { at: at(2) }, c: { at: at(50) } };
  assert.deepEqual(pickDue(['a', 'b', 'c', 'd'], seats, NOW, 9), ['d', 'c', 'a']);
  assert.deepEqual(pickDue(['a', 'b', 'c', 'd'], seats, NOW, 1), ['d']);
});

test('a search that left the boards is forgotten after two days', () => {
  const kept = dropUnlisted({ a: { at: at(60) }, b: { at: at(60) }, c: { at: at(10) } }, ['a'], NOW);
  assert.deepEqual(Object.keys(kept), ['a', 'c']);
});

test('a quoted post is read once, by its number', () => {
  const board = { rows: [{ sources: [{ url: 'https://blog.naver.com/a_b/2231' }, { url: 'https://cafe.naver.com/x/1' }] }, { sources: [{ url: 'https://blog.naver.com/a_b/2231' }] }, {}] };
  assert.deepEqual(citedPosts(board), [{ blog: 'a_b', no: '2231' }]);
  assert.deepEqual(citedPosts(null), []);
});

test('a known post is left alone; one without a day is tried again after four days', () => {
  const posts = [{ no: '1' }, { no: '2' }, { no: '3' }, { no: '4' }];
  const known = { 1: { day: '2026-12-01', at: at(100) }, 2: { day: null, at: at(100) }, 3: { day: null, at: at(20) } };
  assert.deepEqual(pickUnread(posts, known, NOW, 9).map(({ no }) => no), ['2', '4']);
});

test('the day printed on a post is the Korean day', () => {
  const html = (text) => `<span class="se_publishDate pcol2">${text}</span>`;
  assert.equal(dayOf(html('2026. 12. 16. 9:30'), NOW, daysAgo), '2026-12-16');
  assert.equal(dayOf(html('3시간 전'), NOW, daysAgo), '2026-12-24');
  assert.equal(dayOf('<p>삭제된 글</p>', NOW, daysAgo), null);
});

test("today's words are listed and opened before the boards, even when a board word was never measured", () => {
  const best = { topics: [{ topic: '비즈니스·경제', rows: [{ keyword: '부가세 신고기간' }], still: [{ keyword: '연말정산 기간' }] }] };
  const now = Date.parse('2027-01-02T00:00:00Z');
  const listed = listedKeywords({ rows: [{ keyword: '황금' }] }, { topics: [{ rows: [{ keyword: '추천', tier: 'niche' }] }] }, best);
  assert.deepEqual(listed, ['부가세 신고기간', '연말정산 기간', '황금', '추천']);
  const seats = { '부가세 신고기간': { at: '2027-01-01T00:00:00Z' }, '연말정산 기간': { at: '2027-01-01T20:00:00Z' } };
  assert.deepEqual(pickDue(listed, seats, now, 2, todaysWords(best)), ['부가세 신고기간', '황금']);
  assert.deepEqual(todaysWords(null), []);
});
