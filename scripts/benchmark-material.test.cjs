/** 각도 묶음의 재료 모으기(2026-12-25) — 원문 본문 · 기사 · 실제 검색어. 한 곳이 실패해도 나머지로 간다. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { bodyOf, readPost, newsFor, newsQueries, materialFor, sharesQuery } = require('./benchmark-material.cjs');

const page = (body) => `<html><head><script>var se-x=1</script></head><div class="se-main-container"><p>${body}</p><script>alert(1)</script></div></html>`;
const ok = (text) => ({ ok: true, text: async () => text });

test('원문 본문 — 태그와 스크립트를 걷어 내고 본문만, 본문 상자가 없으면 빈칸', () => {
  assert.equal(bodyOf(page('귀걸이는 &quot;불가리&#34; &#x27;신상&#x27;</p><p>청바지는 28만원')), '귀걸이는 "불가리" \'신상\'\n청바지는 28만원');
  assert.equal(bodyOf('<html>로그인이 필요합니다</html>'), '');
  assert.ok(bodyOf(page('가'.repeat(9000))).length <= 2000);
});

test('원문 읽기 — 네이버 블로그 주소만 열고, 막히면 빈칸으로 넘어간다', async () => {
  const opened = [];
  const fetchImpl = async (url) => { opened.push(url); return ok(page('본문')); };
  assert.equal(await readPost('https://blog.naver.com/abc/123', fetchImpl), '본문');
  assert.match(opened[0], /^https:\/\/m\.blog\.naver\.com\/PostView\.naver\?blogId=abc&logNo=123$/);
  assert.equal(await readPost('https://example.com/a/1', fetchImpl), '');
  assert.equal(opened.length, 1);
  assert.equal(await readPost('https://blog.naver.com/abc/1', async () => { throw new Error('시간 초과'); }), '');
});

test('기사 — 검색어의 낱말이 둘 이상 겹치는 기사만, 같은 제목은 한 번, 검색이 실패하면 빈 목록', async () => {
  const items = [
    { title: '<b>장원영</b> 가요대전 귀걸이', description: '불가리 제품', originallink: 'https://news.example/1', pubDate: 'Fri, 25 Dec 2026 10:00:00 +0900' },
    { title: '장원영 가요대전 귀걸이', description: '같은 기사', link: 'https://news.example/2' },
    { title: '전혀 다른 소식', description: '날씨가 춥다', link: 'https://news.example/3' },
  ];
  const got = await newsFor(['장원영 가요대전'], async () => items);
  assert.deepEqual(got.map((n) => n.url), ['https://news.example/1']);
  assert.equal(got[0].at, '2026-12-25T01:00:00.000Z');
  assert.deepEqual(await newsFor(['가'], async () => { throw new Error('한도'); }), []);
  assert.equal(sharesQuery('다이소 천원', '다이소 신상', '천원 메모지'), true);
  assert.equal(sharesQuery('다이소 천원', '다이소 신상', '수납함'), false);
});

test('기사 검색어 — 안내가 고른 검색어 셋까지, 없으면 카드 키워드의 앞 세 낱말', () => {
  assert.deepEqual(newsQueries({ keyword: '가 나 다 라', searchTargets: ['A', 'B', 'C', 'D'] }), ['A', 'B', 'C']);
  assert.deepEqual(newsQueries({ keyword: '가 나 다 라' }), ['가 나 다']);
});

test('한 장의 재료 — 원문은 세 편까지, 본문을 못 읽으면 카드의 요약을 쓰고, 검색어는 겹치지 않게', async () => {
  const sources = [1, 2, 3, 4].map((n) => ({ url: `https://blog.naver.com/a/${n}`, title: `원문 ${n}`, summary: `요약 ${n}` }));
  const fetchImpl = async (url) => (url.endsWith('=2') ? { ok: false } : ok(page('본문')));
  const m = await materialFor({ id: 'x', keyword: '키워드', category: '패션·뷰티', title: '제목', sources, searchTargets: ['검색 하나'] }, { search: async () => [], fetchImpl, suggest: async () => ['검색 하나', '검색 둘'], wait: 0 });
  assert.deepEqual(m.posts.map((p) => p.text), ['본문', '요약 2', '본문']);
  assert.deepEqual(m.suggestions, ['검색 하나', '검색 둘']);
});

test('from 2027-01-25 a card makes one news search, because all boards share 5,000 a day', () => {
  const card = { keyword: '가 나 다 라', searchTargets: ['A', 'B', 'C'] };
  assert.deepEqual(newsQueries(card, Date.parse('2027-01-24T23:59:00+09:00')), ['A', 'B', 'C']);
  assert.deepEqual(newsQueries(card, Date.parse('2027-01-25T00:00:00+09:00')), ['A']);
});
