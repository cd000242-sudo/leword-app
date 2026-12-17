const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('./homefeed-benchmarks-core.cjs');
const now = '2026-09-28T14:00:00.000Z';
const source = { id: 'sample', platform: 'naver-blog', name: '표본', url: 'https://blog.naver.com/sample' };
const post = (extra = {}) => ({ ...source, sourceId: source.id, title: '서울 장기전세 만기 확인', url: 'https://blog.naver.com/sample/123', summary: '서울 장기전세 20년 만기를 앞두고 확인할 내용입니다.', publishedAt: now, capturedAt: now, eventAt: null, metrics: { views: null, likes: null, comments: null }, ...extra });

test('only exact public platform HTTPS hosts and safe paths are fetched', () => {
  for (const url of ['http://rss.blog.naver.com/a.xml', 'https://127.0.0.1/a', 'https://rss.blog.naver.com.evil.test/a', 'https://user:pass@rss.blog.naver.com/a.xml', 'https://rss.blog.naver.com:8443/a.xml', 'https://www.youtube.com/redirect?q=http://localhost']) assert.throws(() => core.assertFetchUrl(url));
  assert.equal(core.assertFetchUrl('https://rss.blog.naver.com/sample.xml').hostname, 'rss.blog.naver.com');
});
test('redirect validation stops before requesting an outside host', async () => {
  let count = 0;
  await assert.rejects(core.fetchText('https://rss.blog.naver.com/sample.xml', { fetchImpl: async () => { count++; return new Response('', { status: 302, headers: { location: 'https://localhost/private' } }); } }));
  assert.equal(count, 1);
});
test('untrusted HTML is plain text and JSON safe for embedding', () => {
  assert.equal(core.plainText('<script>alert(1)</script><b>제목</b>'), '제목');
  assert.ok(!core.serialize({ value: '</script><script>alert(1)</script>' }).includes('<'));
});
test('invalid and future publication dates remain unknown', () => {
  assert.equal(core.validDate('nonsense', now), null);
  assert.equal(core.validDate('2030-01-01', now), null);
  const candidate = core.buildCandidates([post({ publishedAt: null })], now)[0];
  assert.equal(candidate.publishedAt, null);
  assert.equal(candidate.status, 'verify');
  assert.equal(candidate.recommended, false);
});
test('first observations never manufacture reaction growth', () => {
  assert.equal(core.reactionGrowth(post({ metrics: { views: 900 } }), null), null);
  assert.equal(core.reactionGrowth(post({ metrics: { views: 900 } }), post({ capturedAt: now, metrics: { views: 200 } })), null);
});
test('same original syndicated by channels is one discovery, not independent evidence', () => {
  const result = core.buildCandidates([post(), post({ sourceId: 'other', url: 'https://blog.naver.com/other/456' })], now);
  assert.equal(result.length, 1);
  assert.equal(result[0].recommended, false);
  assert.ok(result[0].flags.includes('possible-syndication'));
});
test('old images reposted today do not become a current event', () => {
  const result = core.buildCandidates([post({ title: '241026 아이브 안유진 사진 모음' })], now)[0];
  assert.equal(result.status, 'stale');
  assert.equal(result.eventAt, null);
  assert.ok(result.flags.includes('recycled-material'));
});
/*
 * 2026-09-30 사장님: "벤치마킹을 그렇게 많이 줬는데 이거밖에 없다는 게 말이 안 되잖아".
 * 실측: 판 30장이 전부 채널 1곳짜리였다. '디올과 원영의 만남' 과 '디올원영 어떤데?' 처럼 같은 소재도
 * 조사(의)·붙여쓰기 때문에 겹치는 낱말 0으로 갈렸고, 블로그 RSS 엔 반응 수치가 없어 추천이 0이었다.
 */
const other = (id, title, extra = {}) => post({ sourceId: id, url: `https://blog.naver.com/${id}/9${id.length}1`, title, summary: `${title} 요약입니다.`, ...extra });
test('조사·붙여쓰기가 달라도 같은 소재는 한 묶음이다', () => {
  const result = core.buildCandidates([other('a', '디올과 원영의 만남 🎀'), other('bb', '🎀 디올원영 어떤데?')], now);
  assert.equal(result.length, 1);
  assert.equal(new Set(result[0].sources.map((s) => s.id)).size, 2);
});
test('날짜·인스타그램 같은 공통어만 겹치면 다른 소재다', () => {
  const result = core.buildCandidates([other('a', '260930 에스파 카리나 (katarinabluu) 인스타그램'), other('bb', '260930 아이브 레이 (reinyourheart) 인스타그램')], now);
  assert.equal(result.length, 2);
});
test('한 낱말만 겹치면 다른 소재다', () => {
  assert.equal(core.buildCandidates([other('a', '디올과 원영의 만남'), other('bb', '기다렸던 디올 현진 등장')], now).length, 2);
});
// 실채널 첫 실행(2026-09-30)에서 잘못 묶였던 세 쌍 — 나라 이름 · 질문 틀 · 숫자 든 말이 겹침으로 세였다.
test('나라 이름 · 질문 틀 · 숫자 든 말만 겹치면 다른 소재다', () => {
  const pairs = [
    ['“일본도 다낭도 아니었다” 추석 해외여행 1위, 중국 한국인들 몰린 곳', '[한국 v 중국] 배준호 역전골 ㄷㄷㄷㄷㄷ'],
    ['죽은 구교환 "72시간 뒤 다시 부활" 예매 1위 영화 부활남 원작과 뭐가 다를까', '최민식X한소희 ‘인턴’, 원작과 뭐가 다를까 한국판'],
    ['🚨윤남노가 2년 동안 서먹했던', '소녀시대 탈퇴 후 12년 만에 마린룩으로 냉면 무대 제시카 그동안 무슨 일이 있었나'],
  ];
  for (const [a, b] of pairs) assert.equal(core.buildCandidates([other('a', a), other('bb', b)], now).length, 2, `${a} / ${b}`);
});
test('채널 두 곳 이상이 이틀 안에 다룬 소재는 반응 수치가 없어도 추천이다', () => {
  const result = core.buildCandidates([other('a', '디올과 원영의 만남 🎀'), other('bb', '🎀 디올원영 어떤데?')], now)[0];
  assert.equal(result.recommended, true);
  assert.equal(result.status, 'review-now');
});
test('채널 한 곳뿐이면 추천이 아니다', () => {
  const result = core.buildCandidates([other('a', '디올과 원영의 만남 🎀')], now)[0];
  assert.equal(result.recommended, false);
  assert.equal(result.status, 'verify');
});
test('많은 채널이 다룬 소재가 앞에 선다', () => {
  const result = core.buildCandidates([
    other('a', '안세영 금메달 포상금 얼마'), other('bb', '안세영 금메달 포상금 공개'),
    other('ccc', '디올과 원영의 만남'), other('dddd', '디올원영 어떤데'), other('eeeee', '원영 디올 행사 사진'),
  ], now);
  assert.equal(result[0].title.includes('원영'), true);
  assert.equal(new Set(result[0].sources.map((s) => s.id)).size, 3);
});
test('30장 상한이 없다 — 최근 48시간 소재는 전부 싣는다', () => {
  const posts = Array.from({ length: 45 }, (_, i) => other(`s${i}`, `가나${i}다 라마${i}바 사아${i}자`));
  assert.equal(core.buildCandidates(posts, now).length, 45);
});
test('48시간이 지난 소재는 싣지 않는다', () => {
  assert.equal(core.buildCandidates([post({ publishedAt: '2026-09-25T10:00:00Z' })], now).length, 0);
});
test('old articles and sponsorship cannot receive a recommendation star', () => {
  assert.equal(core.buildCandidates([post({ publishedAt: '2026-06-13T10:00:00Z' })], now).length, 0);
  const result = core.buildCandidates([post({ summary: '업체로부터 제품을 무상 제공받았습니다.' })], now)[0];
  assert.equal(result.recommended, false);
  assert.ok(result.flags.includes('sponsored'));
});
test('RSS strips active text, does not invent missing dates, rejects foreign links', () => {
  const xml = '<rss><channel><title>표본</title><item><title>안전</title><link>https://blog.naver.com/sample/123</link><description><![CDATA[<b>본문</b><script>bad()</script>]]></description><pubDate>bad</pubDate></item><item><title>위험</title><link>https://evil.test/a</link></item></channel></rss>';
  const posts = core.parseRss(xml, source, now).posts;
  assert.equal(posts.length, 1);
  assert.equal(posts[0].publishedAt, null);
  assert.equal(posts[0].summary, '본문');
});
test('total failure retains last successful timestamp and marks stale', () => {
  const previous = { schemaVersion: 1, generatedAt: '2026-09-27T10:00:00Z', candidates: [{ id: 'saved' }], collectedPostCount: 20 };
  const payload = core.buildPayload([{ ...source, status: 'failed', posts: [], capturedAt: now }], now, previous);
  assert.equal(payload.status, 'stale');
  assert.equal(payload.generatedAt, previous.generatedAt);
  assert.equal(payload.candidates[0].id, 'saved');
  assert.equal(payload.attemptedAt, now);
});
// 2026-10-01 출처 188곳 → 48시간 카드가 1,600장을 넘었다. 판 파일 6MB · 화면은 한 번에 다 못 쓴다.
// 추천은 전부 싣고(앞에 선다) 나머지는 우선순위 순으로 채워 1,000장까지만 싣는다.
// 2026-10-06 출처 786곳 → 카드 5,284장 · 추천 791장인데 300장에서 잘라 추천 491장이 버려졌다(실측). 사장님 "300개 초과는 안 보여 주네".
test('카드는 1,000장까지 — 추천이 먼저 들어간다', () => {
  const posts = Array.from({ length: 1040 }, (_, i) => other(`s${i}`, `가나${i}다 라마${i}바 사아${i}자`));
  posts.push(other('x1', '디올과 원영의 만남 🎀'), other('x2', '🎀 디올원영 어떤데?'));
  const result = core.buildCandidates(posts, now);
  assert.equal(result.length, 1000);
  assert.equal(result[0].recommended, true);
});
/*
 * 반응 상승(2026-10-01 사장님 "1번 2번 3번 전부"): 블로그 RSS 엔 반응 수치가 없어 증가를 못 쟀다.
 * 네이버 공감 창구(blog.like.naver.com, 여러 글 한 번에)로 매시 공감 수를 재 이전 수집과 비교한다.
 */
test('공감 창구 응답에서 글별 공감 합계를 뽑는다', () => {
  const json = { contents: [
    { contentsId: 'lovely0477_224426618920', reactions: [{ reactionType: 'like', count: 23 }, { reactionType: 'thanks', count: 2 }] },
    { contentsId: 'bad', reactions: 'x' },
  ] };
  const likes = core.parseLikes(json);
  assert.equal(likes.get('lovely0477_224426618920'), 25);
  assert.equal(likes.has('bad'), false);
  assert.equal(core.parseLikes(null).size, 0);
  assert.equal(core.likeContentsId('https://blog.naver.com/lovely0477/224426618920'), 'lovely0477_224426618920');
  assert.equal(core.likeContentsId('https://www.youtube.com/watch?v=abcdefghijk'), null);
});
test('공감이 이전 수집보다 5 이상 늘면 채널 한 곳이어도 추천이고, 출처에 증가가 남는다', () => {
  const earlier = '2026-09-28T13:00:00.000Z';
  const current = other('a', '디올과 원영의 만남 🎀', { metrics: { views: null, likes: 30, comments: null } });
  const previous = [{ url: current.url, platform: current.platform, capturedAt: earlier, metrics: { views: null, likes: 12, comments: null } }];
  const card = core.buildCandidates([current], now, previous)[0];
  assert.equal(card.recommended, true);
  assert.equal(card.metrics.reactionGrowth.likes.change, 18);
  assert.equal(card.sources[0].growth.likes.change, 18);
  assert.ok(card.why.some((w) => w.includes('공개 반응이 이전 수집보다 늘었습니다')));
});
test('공감이 조금만 늘면(5 미만) 추천이 아니다', () => {
  const current = other('a', '디올과 원영의 만남 🎀', { metrics: { views: null, likes: 14, comments: null } });
  const previous = [{ url: current.url, platform: current.platform, capturedAt: '2026-09-28T13:00:00.000Z', metrics: { views: null, likes: 12, comments: null } }];
  assert.equal(core.buildCandidates([current], now, previous)[0].recommended, false);
});
const hoursBefore = hours => new Date(Date.parse(now)-3600000*hours).toISOString();
const likedPost = (id,hours) => post({url:'https://blog.naver.com/sample/'+id,publishedAt:hoursBefore(hours)});
const prior = (p,hours=4)=>({platform:'naver-blog',url:p.url,capturedAt:hoursBefore(hours),metrics:{likes:0}});
async function measureWithHistory(posts,previous,answer) {
  const {withBlogLikes}=require('./homefeed-benchmarks.cjs');
  const calls=[]; let active=0; let peak=0;
  const fetcher=async url=>{
    const id=new URL(url).searchParams.get('q').slice(5,-1);
    calls.push(id);
    peak=Math.max(peak,++active);
    await Promise.resolve();
    active--;
    return JSON.stringify({contents:answer ? answer(id) : [{contentsId:id,reactions:[{count:8}]}]});
  };
  const [result]=await withBlogLikes([{status:'ok',posts}],now,fetcher,previous);
  return {calls,peak,posts:result.posts};
}
test('공감 실측은 기존 600개 중 200개를 재측정하고 나머지는 새로운 글에 배정한다', async () => {
  const fresh=Array.from({length:650},(_,i)=>likedPost(1000+i,1+i/1000));
  const old=Array.from({length:250},(_,i)=>likedPost(2000+i,25+i/100));
  const previous=old.map(p=>prior(p));
  const {calls,peak,posts}=await measureWithHistory([...fresh,...fresh.slice(0,2),...old],previous);
  assert.equal(peak,4);
  assert.equal(calls.length,600);
  assert.equal(new Set(calls).size,600);
  assert.equal(calls.filter(id=>id.startsWith('sample_2')).length,200);
  assert.equal(calls.filter(id=>id.startsWith('sample_1')).length,400);
  assert.equal(posts[0].metrics.likes,8);
  assert.equal(posts[400].metrics.likes,null);
  assert.equal(fresh[0].metrics.likes,null);
  assert.deepEqual(core.reactionGrowth(posts[652],previous[0]).likes,{change:8,elapsedMinutes:240});
  assert.equal((await measureWithHistory(fresh,[])).calls.length,600,'재측정할 글이 없으면 신규 글에 쓴다');
});
test('이전 실측과 발행일이 유효한 같은 글만 36시간까지 한 번 더 측정한다', async () => {
  const set=Array.from({length:10},(_,i)=>likedPost(3000+i,30));
  const previous=[
    {...prior(set[0]),capturedAt:'2026-09-28T19:00:00+09:00'},
    prior(set[1],25),prior(set[2],-1),prior(set[3],1/60),
    {...prior(set[4]),metrics:{likes:null}},{...prior(set[5]),platform:'youtube'},
    {...prior(set[6]),capturedAt:'bad'},{...prior(set[7]),metrics:{likes:-1}},
    {...prior(set[8]),capturedAt:'2026-09-28T01:00:00'},
    prior(likedPost(3010,37)),prior(likedPost(3011,-1)),
  ];
  const {calls}=await measureWithHistory([...set,...set,likedPost(3010,37),likedPost(3011,-1)],previous);
  assert.deepEqual(calls,['sample_3000']);
});
test('요청과 다른 글의 응답, 불완전한 공감 수, 중복 주소는 재측정 근거로 채우지 않는다', async () => {
  const set=[likedPost(4101,2),likedPost(4102,2),likedPost(4103,2)];
  const {posts,calls}=await measureWithHistory([...set,{...set[0],url:'https://m.blog.naver.com/sample/4101'}],null,
    id=>id==='sample_4101'?[{contentsId:'sample_4102',reactions:[{count:91}]}]:
      [{contentsId:id,reactions:[{count:id==='sample_4102'?'3':0}]}]);
  assert.equal(calls.length,3);
  assert.deepEqual(posts.map(p=>p.metrics.likes),[null,null,0,null]);
});
test('공감 붙이기 — 24시간 안 블로그 글만, 원본은 그대로, 실패해도 계속', async () => {
  const { withBlogLikes } = require('./homefeed-benchmarks.cjs');
  const fresh = post({ url: 'https://blog.naver.com/sample/111', publishedAt: '2026-09-28T12:00:00.000Z' });
  const old = post({ url: 'https://blog.naver.com/sample/222', publishedAt: '2026-09-26T12:00:00.000Z' });
  const broken = post({ url: 'https://blog.naver.com/sample/333', publishedAt: '2026-09-28T13:00:00.000Z' });
  const results = [{ id: 'sample', status: 'ok', posts: [fresh, old, broken] }];
  const asked = [];
  const fetcher = async (url) => {
    asked.push(url);
    if (url.includes('sample_333')) throw new Error('HTTP 500');
    return JSON.stringify({ contents: [{ contentsId: 'sample_111', reactions: [{ count: 7 }] }] });
  };
  const out = await withBlogLikes(results, now, fetcher);
  assert.equal(asked.length, 2, '48시간 전 글은 묻지 않는다');
  assert.equal(out[0].posts[0].metrics.likes, 7);
  assert.equal(out[0].posts[2].metrics.likes, null, '실패한 글은 빈 칸');
  assert.equal(results[0].posts[0].metrics.likes, null, '원본은 바꾸지 않는다');
});
/*
 * 출처 188곳 첫 실수집(2026-10-01)에서 일반어로 잘못 묶인 실례 — '그랜저'+'정신', '얼굴' 하나로 다른 글이 한 카드가 됐다.
 * 겹친 말 중 구체적인 말(사람 · 제품 · 작품 이름 등)이 하나는 있어야 같은 소재다. 일반어 · 숫자 단위 말은 구체어가 아니다.
 */
test('일반어로만 · 구체어 하나로만 겹치면 다른 소재다(188곳 실수집 오묶음)', () => {
  const pairs = [
    ['그랜저 계약 취소각? 정신 차리고 바뀐 디자인 BMW 알피나.', '"드디어 정신차렷나" 실물 공개에 그랜저 취소합니다'],
    ['공룡 얼굴 복원도 근황.jpg', '요즘 2030 여자들이 목숨건다는 동안 얼굴 포인트'],
    ['한채영 미모는 회춘했는데... 아쉬운 패션 스타일 근황', '순간 ‘지디인 줄’.. 살 붙고 확 달라진 연예인 공항패션'],
    ['전지현 맞아? 민낯→란제리룩 반전 생로랑 패션 스타일', '쌩얼로 등장... 레전드 찍은 오늘자 전지현 공항 패션'],
    // 2026-12-04 customer report: a card about one actress's short cut showed 20 titles about another singer.
    // The two posts shared only "머리" (inside "앞머리") and "어울리" — a body part and an opinion verb, not a subject.
    ['"의외로 너무 잘 어울리는데?"..긴 머리보다 숏컷이 잘 어울린 30대 여배우', '카리나는 앞머리 없는게 잘 어울리는 이유'],
  ];
  for (const [a, b] of pairs) assert.equal(core.buildCandidates([other('a', a), other('bb', b)], now).length, 2, `${a} / ${b}`);
});
test('구체어가 둘 겹치면 일반어가 섞여도 같은 소재다', () => {
  const pairs = [
    ['전지현 생로랑 파리 패션쇼 착장 공개', '쌩얼로 등장... 전지현 생로랑 공항 패션'],
    ['왜 슬슬 기어나와... 제발 유행 안 됐으면 하는 2000년대 패션', '패션은 돌고 돈다지만... 제발 다시 유행 안했으면 하는 2000년대 룩'],
    ['SNS 난리 난 산타걸 카리나, 앞머리 하나로 이렇게 달라진다고?', '카리나는 앞머리 없는게 잘 어울리는 이유'],
  ];
  for (const [a, b] of pairs) assert.equal(core.buildCandidates([other('a', a), other('bb', b)], now).length, 1, `${a} / ${b}`);
});

test('유튜브 RSS 는 404 · 500 이 섞여 온다(2026-10-01 실측: 같은 주소가 404 → 200 → 404) — 세 번까지 다시 받는다', async () => {
  const { collect } = require('./homefeed-benchmarks.cjs');
  const yt = { id: 'Behind_Master', platform: 'youtube', url: 'https://www.youtube.com/@Behind_Master' };
  const rss = '<feed><title>리스팩트 이진호</title><entry><title>영상 하나</title><link href="https://www.youtube.com/watch?v=abcdefghijk"/><published>2026-09-28T10:00:00+00:00</published></entry></feed>';
  let rssCalls = 0;
  const flaky = async (url) => {
    if (!url.includes('feeds/videos.xml')) return '<script>{"externalId":"UCbp1HhKUDmeI6enMXUxtgrg"}</script>';
    rssCalls += 1;
    if (rssCalls < 3) throw new Error('HTTP 404');
    return rss;
  };
  const ok = await collect(yt, now, flaky);
  assert.equal(ok.status, 'ok');
  assert.equal(rssCalls, 3);
  rssCalls = -10; // 계속 실패하면 세 번에서 멈추고 실패로 적는다
  const failed = await collect(yt, now, async (url) => { if (!url.includes('feeds/videos.xml')) return '{"externalId":"UCbp1HhKUDmeI6enMXUxtgrg"}'; rssCalls += 1; throw new Error('HTTP 404'); });
  assert.equal(failed.status, 'failed');
  assert.equal(rssCalls, -7);
});

test('분야 — 자동차·IT · 건강을 따로 가르고, 제목에 단서가 없으면 출처 블로그 주제로(사이트 homefeedLive 와 같은 사례, 2026-10-01)', () => {
  assert.equal(core.category('그랜저 하이브리드 연비 실제로 타보니'), '자동차·IT');
  assert.equal(core.category('아이폰 18 프로 출시일과 가격 정리'), '자동차·IT');
  assert.equal(core.category('이제 과태료에 벌점까지 깜빡이 키셨나요'), '자동차·IT');
  assert.equal(core.category('위고비 끊고 26일 만에 10kg 뺀 식단'), '건강');
  assert.equal(core.category('요즘 다들 이렇게 한다는 그것', ['IT/차테크', 'IT/차테크', '스포츠']), '자동차·IT');
  assert.equal(core.category('요즘 다들 이렇게 한다는 그것', ['건강 상식']), '건강');
  assert.equal(core.category('요즘 다들 이렇게 한다는 그것'), '사회·이슈');
  // 제목 단서가 출처 주제보다 먼저다 — 차테크 블로거가 쓴 축구 글은 스포츠
  assert.equal(core.category('손흥민 결승골 터진 순간 아시안게임', ['IT/차테크']), '스포츠·게임');
  assert.equal(core.category('41홈런으로 홈런왕 굳히나 기아타이거즈 김도영'), '스포츠·게임');
});
test('출처 주제가 게시물과 판 출처 목록에 실린다 — 실시간 판이 같은 분야를 매기려면 필요하다', async () => {
  const { collect } = require('./homefeed-benchmarks.cjs');
  const rss = '<rss><channel><title>차 블로그</title><item><title>그랜저 연비</title><link>https://blog.naver.com/car1/111</link><description>요약</description><pubDate>Mon, 28 Sep 2026 10:00:00 +0900</pubDate></item></channel></rss>';
  const result = await collect({ id: 'car1', platform: 'naver-blog', url: 'https://blog.naver.com/car1', feedUrl: 'https://rss.blog.naver.com/car1.xml', topic: 'IT/차테크' }, now, async () => rss);
  assert.equal(result.topic, 'IT/차테크');
  assert.equal(result.posts[0].topic, 'IT/차테크');
  const payload = core.buildPayload([result], now, null, []);
  assert.equal(payload.sources[0].topic, 'IT/차테크');
  assert.equal(payload.candidates[0].category, '자동차·IT');
});

// 2026-10-08 사장님 "카테고리 제대로 — 차범근 · 부캉이 · 마케팅 글이 자동차·IT" — 출처 블로그 주제(IT/차테크)만 보고 넣었다.
// 제목 → 요약 순으로 단서를 찾고, 블로그 주제는 요약이 아예 없는 글에만 쓴다(요약이 있는데 단서가 없으면 사회·이슈).
test('분야 — 요약까지 보고, 요약이 있으면 블로그 주제를 믿지 않는다(차범근 · 부캉이 · 마케팅 실사고)', () => {
  const IT = ['IT/차테크', 'IT/차테크', 'IT/차테크'];
  assert.equal(core.category("[에나가]손흥민, 전설 차범근 넘었다... A매치 최다 59호골 '새 역사'", IT, '우즈베크전서 프리킥 선제골 A매치 4연전 마지막 경기'), '스포츠·게임');
  assert.equal(core.category('부산 상어 부캉이 정체는? 이름부터 특별한 흑상어 이야기', IT, '"부산에 상어가 나타났다"는 소식에 한동안 관심이 뜨거웠죠. 바로 부캉이예요. 약 3m 크기의 암컷 흑상어였어요'), '사회·이슈');
  assert.equal(core.category('10월 7일 마케팅 뉴스', IT, '1. 유튜브 MAU 5074만명, 넷플릭스의 3배 넘어 9월 국내 유튜브 앱 월간 이용자, 쿠팡은 3565만명'), '사회·이슈');
  assert.equal(core.category('요즘 다들 이렇게 한다는 그것', IT, '신형 그랜저를 한 달 타 보니 연비가 이렇게 나왔습니다'), '자동차·IT');
  assert.equal(core.category('요즘 다들 이렇게 한다는 그것', IT, ''), '자동차·IT', '요약이 없으면 예전처럼 블로그 주제');
});

// 2026-10-10 사장님 "이렇게 쓰세요 · 반드시 · 넣지 말 것이 하드코딩 — 뻔한 소리". 수집 단계는 안내를 찍지 않는다(CI 구독 AI 가 카드별로 짓는다).
test('카드에 고정 작성 안내를 찍지 않는다 — 작성 전 확인은 그 카드 경고(협찬 · 민감 의혹)만', () => {
  const at = new Date().toISOString();
  const posts = [
    { sourceId: 's1', platform: 'naver-blog', name: 'a', title: '장기전세 만기 연장 조건 바뀐다', url: 'https://blog.naver.com/a/1', publishedAt: at, capturedAt: at, summary: '장기전세 만기 연장 조건이 바뀐다는 공고', metrics: {} },
    { sourceId: 's2', platform: 'naver-blog', name: 'b', title: '독감 무료 접종 대상 정리', url: 'https://blog.naver.com/b/1', publishedAt: at, capturedAt: at, summary: '제품을 무상으로 제공받아 작성한 독감 무료 접종 대상', metrics: {} },
  ];
  const cards = core.buildCandidates(posts, at);
  assert.ok(cards.length >= 1);
  for (const c of cards) {
    assert.equal(c.writingDirection, '');
    assert.deepEqual(c.mustInclude, []);
    assert.deepEqual(c.mustAvoid, []);
    assert.equal(c.verificationNeeded.some((v) => /원출처의 실제 사건 날짜|사진 원작자/.test(v)), false);
  }
  assert.ok(cards.some((c) => c.verificationNeeded.includes('상업적 관계와 홍보성 주장 확인')), '협찬 카드 경고는 남는다');
});

// 2026-10-22 사장님 "벤치마킹 블로그를 접속하는 법을 모르는 것 같다 · 이미지도 같이 볼 수 있게" — 원문 대표 이미지(썸네일)를 싣는다.
test('RSS 본문의 첫 이미지를 원문 썸네일로 싣는다 — 네이버 이미지 서버 https 주소만', () => {
  const xml = `<?xml version="1.0"?><rss><channel><title>블로그</title>
    <item><title>글1</title><link>https://blog.naver.com/a/1</link><pubDate>Wed, 21 Oct 2026 10:00:00 +0900</pubDate><description>&lt;img src="https://blogthumb.pstatic.net/abc/30.jpg?type=s3"&gt; 본문</description></item>
    <item><title>글2</title><link>https://blog.naver.com/a/2</link><pubDate>Wed, 21 Oct 2026 10:00:00 +0900</pubDate><description>&lt;img src="http://evil.example/x.jpg"&gt; 본문</description></item>
  </channel></rss>`;
  const { posts } = core.parseRss(xml, { id: 'a', platform: 'naver-blog' }, '2026-10-21T03:00:00.000Z');
  assert.equal(posts[0].image, 'https://blogthumb.pstatic.net/abc/30.jpg?type=s3');
  assert.equal(posts[1].image, undefined, '다른 서버 · http 주소는 싣지 않는다');
});

test('유튜브 썸네일도 원문 이미지로 싣는다', () => {
  const xml = '<feed xmlns:media="x"><title>채널</title><entry><title>영상</title><link href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"/><published>2026-10-21T01:00:00Z</published><media:group><media:description>설명</media:description><media:thumbnail url="https://i2.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"/></media:group></entry></feed>';
  const r = core.parseYoutube(xml, { id: 'y', platform: 'youtube' }, '2026-10-21T03:00:00.000Z');
  assert.equal(r.posts[0].image, 'https://i2.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
});

/*
 * 2026-10-27 실측 추천 규칙 — 25일치 어드바이저 홈판 상위 × 판 28개 대조.
 * 출처 블로그의 상위 이력(3회+ 카드 적중 4.2% vs 이력 0 카드 0.3%)이나 공감 10+ 가 있어야 추천.
 * "지금 추천 + (이력 1+ 또는 공감 10+)" → 추천 69%→33%, 적중률 1.06%→1.94%, 실제로 뜬 카드의 79% 유지.
 * 이력 파일이 없으면(빈 Map) 예전 규칙 그대로 — CI 가 파일을 못 읽어도 판이 비지 않는다.
 */
test('이력 파일이 있으면 상위 이력 블로그 소재나 공감 10+ 만 추천한다', () => {
  // 그룹으로 묶이는 한 쌍은 위 '카드는 1,000장까지' 테스트의 x1 · x2 와 같다.
  const pair = (likes) => [other('a', '디올과 원영의 만남 🎀', { metrics: { views: null, likes, comments: null } }), other('b', '🎀 디올원영 어떤데?')];
  assert.equal(core.buildCandidates(pair(null), now)[0].recommended, true, '이력 파일 없음 → 예전 규칙');
  assert.equal(core.buildCandidates(pair(null), now, [], new Map([['zzz', 3]]))[0].recommended, false, '이력도 공감도 없음 → 추천 아님');
  const hist = core.buildCandidates(pair(null), now, [], new Map([['b', 3]]))[0];
  assert.equal(hist.recommended, true, '출처 블로그가 상위 이력 3회');
  assert.equal(hist.sources.find((s) => s.url.includes('/b/')).homefeedTops, 3);
  assert.match(hist.why.join(' '), /홈판 상위 3회/);
  assert.equal(core.buildCandidates(pair(12), now, [], new Map([['zzz', 3]]))[0].recommended, true, '공감 10+');
});
test('상위 이력이 많은 소재가 우선순위에서 앞선다', () => {
  const a = other('a', '디올과 원영의 만남 🎀');
  const b = other('b', '🎀 디올원영 어떤데?');
  const p1 = core.buildCandidates([a, b], now, [], new Map([['b', 1]]))[0].priority;
  const p3 = core.buildCandidates([a, b], now, [], new Map([['b', 3]]))[0].priority;
  assert.ok(p3 > p1);
});
test('판이 홈판 상위 이력을 싣는다 — 화면 실시간 판이 같은 추천 규칙을 쓰게', () => {
  const results = [{ id: 'a', status: 'ok', posts: [other('a', '디올과 원영의 만남 🎀'), other('b', '🎀 디올원영 어떤데?')] }];
  assert.deepEqual(core.buildPayload(results, now, null, [], new Map([['b', 3]])).homefeedTopBlogs, { b: 3 });
  assert.equal(core.buildPayload(results, now, null, []).homefeedTopBlogs, undefined);
});
/*
 * 비평 5번(2026-10-27): 일반인 출연자 논란 · 일반인 사건은 추천하지 않고, 같은 소재 추천은 3장까지.
 * 사이트 spa/src/lib/homefeedLive.mjs 가 같은 사례를 잠근다.
 */
test('일반인 출연자 논란 · 일반인 사건은 추천하지 않는다 — 데이트 공개 · 비유("살인 태클")는 그대로', () => {
  const card = (a, b) => { const r = core.buildCandidates([other('a', a), other('b', b)], now); assert.equal(r.length, 1, `${a} / ${b}`); return r[0]; };
  const feud = card('나는솔로 31기 상철 불화설 다시 나온 이유', '31기 상철 불화설 진짜일까 나는솔로');
  assert.equal(feud.recommended, false);
  assert.ok(feud.flags.includes('private-person'));
  assert.match(feud.why.join(' '), /일반인/);
  assert.equal(card('강서구 동거녀 살인 사건 전말', '강서구 동거녀 살인 사건 실체').recommended, false);
  assert.equal(card('나는솔로 32기 옥순 광수 낙엽길 데이트 공개', '32기 옥순 광수 낙엽길 데이트 나는솔로').recommended, true);
  assert.equal(card('황문기 김진수 살인 태클 시즌아웃', '김진수 살인 태클 황문기 시즌아웃 수술').recommended, true);
});
test('같은 소재 추천은 3장까지 — 넷째부터 추천에서 빠지고 판에는 남는다', () => {
  const words = [['사과', '포도', '수박', '참외'], ['기차', '버스', '택시', '지하철'], ['연필', '지우개', '공책', '가위'], ['바다', '하늘', '구름', '바람']];
  const posts = words.flatMap((w, i) => [other(`p${i}`, `100일의 거짓말 ${w.join(' ')}`), other(`q${i}`, `${w.join(' ')} 100일의 거짓말 이야기`)]);
  const result = core.buildCandidates(posts, now);
  assert.equal(result.length, 4);
  assert.equal(result.filter((c) => c.recommended).length, 3);
  const dropped = result.find((c) => !c.recommended);
  assert.match(dropped.why.join(' '), /같은 소재 추천이 이미 3장/);
  assert.equal(dropped.status, 'verify');
  assert.equal(result.at(-1), dropped, '빠진 카드는 추천 뒤로 선다');
});
