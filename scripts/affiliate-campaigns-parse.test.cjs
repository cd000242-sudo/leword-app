const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createBlogMeasurement } = require('./affiliate-campaigns-parse');

test('상품명·니즈·슬롯에서 같은 공식 검색어 응답으로 문서수와 상위 글을 측정한다', async () => {
  const measure = createBlogMeasurement({ naverClientId: 'id', naverClientSecret: 'secret' }, async (url, init) => {
    assert.equal(new URL(url).hostname, 'openapi.naver.com');
    assert.equal(new URL(url).searchParams.get('query'), '한일 온풍기');
    assert.equal(init.headers['X-Naver-Client-Id'], 'id');
    assert.equal(init.headers['X-Naver-Client-Secret'], 'secret');
    return Response.json({ total: 200, items: [{ title: '한일 온풍기 후기' }] });
  });
  assert.deepEqual(await measure('한일 온풍기'), { documentCount: 200, serpTop: { sampled: 1, exact: 1, partial: 0 } });
});

test('HUB 일별 한도 소진 뒤 등록된 개발자센터 인증으로 다음 검색어도 측정한다', async () => {
  let hub = 0, legacy = 0;
  const measure = createBlogMeasurement({ naverClientId: 'id', naverClientSecret: 'secret' }, async () => {
    hub++;
    throw Object.assign(new Error(), { name: 'ApiHubQuotaExhaustedError' });
  }, async () => { legacy++; return Response.json({ total: 0, items: [] }); });
  assert.equal((await measure('a')).documentCount, 0);
  assert.equal((await measure('b')).documentCount, 0);
  assert.deepEqual([hub, legacy], [1, 2]);
});

test('일시적 요청 제한과 실패한 응답은 문서 0개로 집계하지 않는다', async () => {
  for (const reply of [new Response(null, { status: 429 }), Response.json({ total: null, items: [] })]) {
    let legacy = 0;
    const measure = createBlogMeasurement({}, async () => reply, async () => { legacy++; });
    assert.equal(await measure('a'), null);
    assert.equal(legacy, 0);
  }
});

test('2027-01-25 부터는 200 을 글 수로 적지 않고, 한도가 차도 다른 키로 넘어가지 않는다', async () => {
  const keys = { naverClientId: 'id', naverClientSecret: 'secret' };
  const after = { ledger: { 온풍기: [48_200, 20270122] }, now: () => Date.parse('2027-01-26T09:00:00+09:00') };
  const answer = (total) => async () => Response.json({ total, items: [{ title: '온풍기 후기' }] });
  const count = async (total, keyword) => (await createBlogMeasurement(keys, answer(total), fetch, after)(keyword)).documentCount;
  assert.equal(await count(200, '온풍기'), 48_200);
  assert.equal(await count(200, '처음 보는 말'), null);
  assert.equal(await count(37, '처음 보는 말'), 37);

  let legacy = 0;
  const second = async () => { legacy += 1; return Response.json({ total: 3, items: [] }); };
  const spent = async () => { throw Object.assign(new Error(), { name: 'ApiHubQuotaExhaustedError' }); };
  const refused = async () => ({ status: 429, ok: false, url: 'https://naverapihub.apigw.ntruss.com/search/v1/blog', text: async () => '일별 사용량 한도 초과' });
  assert.equal(await createBlogMeasurement(keys, spent, second, after)('온풍기'), null);
  assert.equal(await createBlogMeasurement(keys, refused, second, after)('온풍기'), null);
  assert.equal(legacy, 0);
});

test('이전 HUB 어댑터는 일별 제한일 때만 공식 개발자센터로 전환한다', async () => {
  for (const [body, expected] of [['일별 사용량 한도 초과', 310], ['too many requests', null]]) {
    const hub = async () => ({
      status: 429, ok: false, url: 'https://naverapihub.apigw.ntruss.com/search/v1/blog', text: async () => body,
    });
    const legacy = async () => Response.json({ total: 310, items: [] });
    const measure = createBlogMeasurement({ naverClientId: 'id', naverClientSecret: 'secret' }, hub, legacy);
    const result = await measure('온풍기');
    assert.equal(result?.documentCount ?? null, expected);
  }
});
