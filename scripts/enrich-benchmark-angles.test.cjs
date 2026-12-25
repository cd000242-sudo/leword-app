/** 각도 묶음 창고(2026-12-25 사장님 "각도를 틀거나 제목에 쓸 말을 알려 주고 그걸로 제목을 보여 달라"). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { prunePacks, byTurns, pickPackTargets, withSearchTargets, generatePacks, titleEntries, mergeTitles, mergePacks, newsSearch, GRACE_MS } = require('./enrich-benchmark-angles.js');

const now = Date.parse('2026-12-25T09:00:00.000Z'); const iso = (ms) => new Date(ms).toISOString();
const pack = { seen: '다 아는 이야기', hooks: [], angles: [{ kind: '보이는 것', titles: ['가1', '가2'] }, { kind: '돈과 값', titles: ['나1'] }, { kind: '다음 일', titles: ['다1', '다2'] }], avoid: [] };
const card = (id, category, priority, more = {}) => ({ id, keyword: id, category, priority, recommended: false, urls: [`https://blog.naver.com/b/${id}`], ...more });
const row = (id, more = {}) => ({ id, urls: [`https://blog.naver.com/b/${id}`], pack, at: iso(now), rules: 'R', ...more });

test('창고 정리 — 지금 판에 있거나 하루 안에 지은 묶음만, 통과 못 한 기록은 12시간만', () => {
  const board = { candidates: [{ id: 'a', sources: [] }, { id: 'b2', sources: [{ url: 'https://blog.naver.com/b/b' }] }] };
  const old = iso(now - GRACE_MS - 1);
  const out = prunePacks({ packs: [row('a', { at: old }), row('b', { at: old }), row('c', { at: old }), row('d'), { id: 'e' }], misses: [{ id: 'm', at: iso(now) }, { id: 'n', at: iso(now - 13 * 3600e3) }] }, board, now);
  assert.deepEqual(out.packs.map((p) => p.id), ['a', 'b', 'd']);
  assert.deepEqual(out.misses.map((m) => m.id), ['m']);
});

test('고르기 — 분야를 번갈아, 순위를 지키며, 이미 지은 카드와 최근 못 지은 카드는 빼고, 옛 규칙은 맨 뒤', () => {
  assert.deepEqual(byTurns([card('s1', '사회', 9), card('s2', '사회', 8), card('e1', '연예', 7)]).map((c) => c.id), ['s1', 'e1', 's2']);
  const cards = [card('s1', '사회', 9), card('s2', '사회', 8), card('s3', '사회', 7), card('e1', '연예', 6), card('done', '연예', 10), card('miss', '연예', 10), card('old', '연예', 10), card('rec', '사회', 1, { recommended: true })];
  const store = { packs: [row('done'), row('old', { rules: '옛' })], misses: [{ id: 'miss', at: iso(now) }] };
  assert.deepEqual(pickPackTargets(cards, store, 'R', { top: 300, max: 10 }).map((c) => c.id), ['rec', 'e1', 's1', 's2', 's3', 'old']);
  assert.deepEqual(pickPackTargets(cards, store, 'R', { top: 300, max: 2 }).map((c) => c.id), ['rec', 'e1']);
});

test('안내가 고른 검색어를 카드 id 나 원문 주소로 찾아 붙인다', () => {
  const guides = [{ id: 'x', urls: ['https://blog.naver.com/b/a'], guide: { searchTargets: ['검색 하나', '검색 둘', '셋', '넷'] } }];
  const [a, b] = withSearchTargets([card('a', '연예', 1), card('b', '연예', 1)], guides, { candidates: [{ id: 'a', sources: [{ url: 'u' }] }] });
  assert.deepEqual(a.searchTargets, ['검색 하나', '검색 둘', '셋']); assert.deepEqual(a.sources, [{ url: 'u' }]); assert.deepEqual(b.searchTargets, []);
});

test('짓기 — 한도에 닿으면 새 카드를 시작하지 않고, 묶음이 안 나온 카드는 따로 적는다', async () => {
  const asked = [];
  const packFor = async (m) => { asked.push(m.id); if (m.id === 'none') return { pack: null, dropped: ['ANGLE_THIN'], provider: 'claude' }; if (m.id === 'limit') throw new Error('원인 코드: rate_limited'); return { pack, dropped: [], provider: 'claude' }; };
  const out = await generatePacks(['ok', 'none', 'limit', 'late'].map((id) => card(id, '연예', 1)), { concurrency: 1, budgetMs: 1e6, material: async (c) => ({ id: c.id }), packFor, rules: 'R', now: () => now });
  assert.deepEqual(asked, ['ok', 'none', 'limit']);
  assert.deepEqual(out.made.map((m) => m.id), ['ok']); assert.deepEqual(out.missed, ['none']);
  assert.equal(out.rateLimited, true); assert.equal(out.skipped, 1); assert.equal(out.failed, 1);
});

test('제목 창고 — 각도마다 첫 제목이 앞에 오고, 같은 카드나 같은 원문의 옛 제목을 대신한다', () => {
  assert.deepEqual(titleEntries([row('a')])[0].titles, ['가1', '나1', '다1', '가2', '다2']);
  const board = { candidates: [{ id: 'a', sources: [] }, { id: 'z', sources: [] }] };
  const store = { entries: [{ id: 'a', titles: ['옛'], urls: [], at: iso(now) }, { id: 'old-id', titles: ['옛'], urls: ['https://blog.naver.com/b/a'], at: iso(now) }, { id: 'z', titles: ['그대로'], urls: [], at: iso(now) }, { id: 'gone', titles: ['치움'], urls: [], at: iso(now - 3 * GRACE_MS) }] };
  assert.deepEqual(mergeTitles(store, [row('a')], board, now).map((e) => [e.id, e.titles[0]]), [['z', '그대로'], ['a', '가1']]);
});

test('묶음 창고 — 새 묶음이 옛 묶음과 못 지은 기록을 대신한다', () => {
  const out = mergePacks({ packs: [row('a', { rules: '옛' }), row('b')], misses: [{ id: 'c', at: iso(now) }] }, { made: [row('a'), row('c')], missed: ['d'] }, now);
  assert.deepEqual(out.packs.map((p) => [p.id, p.rules]), [['b', 'R'], ['a', 'R'], ['c', 'R']]);
  assert.deepEqual(out.misses.map((m) => m.id), ['d']);
});

test('기사 검색 — 한도가 끝나면 그 회차에는 더 부르지 않는다', async () => {
  let calls = 0;
  const search = newsSearch(async () => { calls += 1; return calls === 1 ? { ok: true, json: async () => ({ items: [1] }) } : { ok: false, status: 429 }; }, {}, () => {});
  assert.deepEqual(await search('가'), [1]); assert.deepEqual(await search('나'), []); assert.deepEqual(await search('다'), []);
  assert.equal(calls, 2);
});
