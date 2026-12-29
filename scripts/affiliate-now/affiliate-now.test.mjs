import assert from 'node:assert/strict';
import test from 'node:test';
import { daysAgo, readPage } from './page.mjs';
import { arrange, isWorthWriting, judgePage, likeness, pickCandidates, pickProduct, pickToOpen, pickToWatch, weigh } from './rules.mjs';
import { daysUntilLunar, seasonOf, seasonsNow } from './season.mjs';
import { ask, countPosts, openPage, searchTrend } from './sources.mjs';

const at = (day) => Date.parse(`${day}T09:00:00+09:00`);
const NOW = at('2026-12-24');
const related = (keyword, volume, more = {}) => ({ keyword, volume, group: '주방용품', competition: '높음', adDepth: 10, adClicks: 100, ...more });
const proven = (keyword, more = {}) => ({ keyword, word: null, volume: 5000, docs: 5000, price: 30_000, products: 40, seat: 'open', week: 4, small: null, season: null, up: null, sold: 500, category: 'a', ...more });

test('from 2027-01-25 big counts come from the ledger with their day, and "200" is never a count', async () => {
  const original = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => { const word = decodeURIComponent(/query=([^&]*)/.exec(url)[1]); asked.push(word); return { status: 200, json: async () => ({ total: word === '작은 말' ? 150 : 200 }) }; };
  try {
    const rows = [related('가을 단풍', 900), related('작은 말', 800), related('모르는 말', 700)];
    const options = { ledger: { 가을단풍: [5000, 20270120] }, now: at('2027-02-01') };
    const counted = await countPosts({ hubId: 'a', hubKey: 'b', hubBase: 'https://hub' }, rows, options);
    assert.deepEqual(counted.map(({ keyword, docs }) => [keyword, docs]), [['가을 단풍', 5000], ['작은 말', 150]]);
    assert.equal(counted[0].docsAt, '2027-01-19T15:00:00.000Z');
    assert.deepEqual(asked, ['작은 말', '모르는 말']);
    const before = await countPosts({ hubId: 'a', hubKey: 'b', hubBase: 'https://hub' }, rows, { ...options, now: at('2027-01-20') });
    assert.deepEqual(before.map(({ docs }) => docs), [200, 150, 200]);
    const many = Array.from({ length: 400 }, (_, n) => related(`말${n}`, 1000 + n));
    asked.length = 0;
    await countPosts({ hubId: 'a', hubKey: 'b', hubBase: 'https://hub' }, many, options);
    assert.equal(asked.length, 250);
    assert.equal(asked[0], '말399');
  } finally { globalThis.fetch = original; }
});

test('dates on the page become days, and an unknown date is never "today"', () => {
  assert.equal(daysAgo('어제', NOW), 1);
  assert.equal(daysAgo('2주 전', NOW), 14);
  assert.equal(daysAgo('2026.12.01.', NOW), 23);
  assert.equal(daysAgo('네이버쇼핑', NOW), null);
});

test('a page that is not a result page proves nothing', () => {
  assert.equal(readPage('<html>차단</html>', NOW).read, false);
  assert.equal(judgePage({ read: false, posts: [], products: [] }), null);
});

test('a page is read: post dates, blog ids, real products and ads apart', () => {
  const post = (blog, when) => `<a href="https://blog.naver.com/${blog}/223" class="x" data-heatmap-target="articleSourceJSX_createdDate">${when}</a>`;
  const state = { initProps: { pagedSlot: [{ slots: [
    { data: { productName: '[N배송] [1+1] 저압<b>냄비</b> 24cm', discountedSalePrice: 199000, totalReviewCount: 120, purchaseCount: 608, mallName: '몰', productUrl: { mobileUrl: 'https://m.smartstore.naver.com/a/products/1?NaPm=x' }, lCatId: '50000008' } },
    { data: { productName: '광고 냄비', discountedSalePrice: 99000, sourceType: 'AD' } },
  ] }] } };
  const page = readPage(`네이버 검색${post('small', '1일 전')}${post('small', '1일 전')}${post('old', '2024.01.01.')}<script>naver.search.ext.x._INITIAL_STATE = ${JSON.stringify(state)};</script>${' '.repeat(100_001)}`, NOW);
  assert.deepEqual(page.posts.map(({ blog, age }) => [blog, age > 7]), [['small', false], ['old', true]]);
  assert.equal(page.products[0].name, '저압 냄비 24cm');
  assert.equal(page.products[0].url, 'https://m.smartstore.naver.com/a/products/1');
  assert.equal(page.products[0].sold, 608);
  assert.equal(pickProduct(page.products, '저압냄비').count, 1);
});

test('products are found wherever the block keeps them', () => {
  const state = { initProps: { exploreContents: [{ products: [{ productName: '발마칸 코트', discountedSalePrice: 87900 }] }] } };
  const page = readPage(`네이버 검색 _INITIAL_STATE=${JSON.stringify(state)}${' '.repeat(100_001)}`, NOW);
  assert.deepEqual(page.products.map(({ name, price }) => [name, price]), [['발마칸 코트', 87900]]);
});

test('the product on the card is what was searched, not its spare part', () => {
  const goods = [
    { name: '부가부 드래곤플라이 풋머프', price: 90_000, reviews: 900 }, { name: '부가부 드래곤플라이 유모차', price: 1_200_000, reviews: 30 },
    { name: '부가부 버터플라이', price: 700_000, reviews: 500 }, { name: '드래곤플라이 호환 커버', price: 20_000, reviews: 5000 },
  ];
  assert.equal(pickProduct(goods, '부가부드래곤플라이').product.name, '부가부 드래곤플라이 유모차');
  assert.equal(likeness('저압냄비추천', '알텐바흐 저압냄비 11L'), 1);
});

test('among the products that fit, the one people buy is shown; a badly rated one is not', () => {
  const goods = [
    { name: '어그부츠 A', price: 90_000, reviews: 2400, sold: 0 }, { name: '어그부츠 B', price: 95_000, reviews: 300, sold: 1069, score: 4.8 },
    { name: '어그부츠 C', price: 80_000, reviews: 100, sold: 5000, score: 3.9 }, { name: '어그부츠 광고', price: 90_000, reviews: 9, sold: 90_000, ad: true },
  ];
  const { product, sold } = pickProduct(goods, '어그부츠');
  assert.equal(product.name, '어그부츠 B');
  assert.equal(sold, 6069, 'an ad is not counted');
  const few = { name: '어그부츠 D', price: 90_000, reviews: 3, sold: 15 };
  assert.equal(pickProduct([goods[0], few], '어그부츠').product.name, '어그부츠 A', 'fifteen purchases do not beat 2,400 reviews');
});

test('the season changes what is looked for, and a season that is over is dropped', () => {
  assert.equal(daysUntilLunar(1, 1, NOW), 45);
  assert.deepEqual(seasonsNow(NOW).map(({ id }) => id), ['연말', '겨울']);
  assert.ok(seasonsNow(at('2027-01-10')).some(({ id }) => id === '설'));
  assert.ok(seasonsNow(at('2027-06-20')).some(({ id }) => id === '장마'));
  assert.equal(seasonOf('크리스마스트리', NOW), 'over');
  assert.equal(seasonOf('차량용핫팩', NOW), '겨울');
  assert.equal(seasonOf('차량용핫팩', at('2027-06-20')), 'over');
  assert.equal(seasonOf('2025다이어리', NOW), 'over');
  assert.equal(seasonOf('2027다이어리', NOW), '연말');
  assert.equal(seasonOf('2025ml텀블러', NOW), null, 'a size is not a year');
  assert.equal(seasonOf('저압냄비', NOW), null);
});

test('only searches one can buy from are looked at', () => {
  const words = new Map([['냄비', '냄비'], ['저압냄비', '저압냄비']]);
  const rows = [related('저압냄비', 30_000), related('냄비 수리', 3000), related('냄비 맛집', 3000), related('저압냄비 추천', 900), related('냄비세트', 100), related('쿠쿠', 9000, { adDepth: 1 }), related('오왈라', 9000)];
  assert.deepEqual(pickCandidates(rows, words, { now: NOW }).map(({ keyword, word, buying }) => [keyword, word, buying]), [
    ['저압냄비', '저압냄비', false], ['저압냄비 추천', '저압냄비', true], ['오왈라', null, false],
  ]);
});

test('pages are opened for the emptiest searches first, a few buying words too, never a crowded one', () => {
  const rows = [{ keyword: 'a', volume: 1000, docs: 90_000, buying: true }, { keyword: 'b', volume: 1000, docs: 500 }, { keyword: 'c', volume: 1000, docs: 3000 }, { keyword: 'd', volume: 1000, docs: 50_000 }];
  assert.deepEqual(pickToOpen(rows, 10).map(({ keyword }) => keyword), ['b', 'c', 'a']);
});

test('what rises this week is opened before what is only empty, and what falls away is not opened', () => {
  const rows = [
    { keyword: '비어 있음', volume: 1000, docs: 900, up: 1 }, { keyword: '뜨는 중', volume: 1000, docs: 2000, up: 2 },
    { keyword: '지나감', volume: 1000, docs: 100, up: 0.4 }, { keyword: '붐빔', volume: 1000, docs: 40_000, up: 3 },
  ];
  assert.deepEqual(pickToWatch(rows, 10).map(({ keyword }) => keyword), ['지나감', '비어 있음', '뜨는 중']);
  assert.equal(pickToWatch([...rows, { keyword: '가습기 추천', volume: 9000, docs: 400_000, buying: true }], 10)[0].keyword, '가습기 추천', 'a buying word is watched even when crowded');
  assert.deepEqual(pickToOpen(pickToWatch(rows, 10), 10).map(({ keyword }) => keyword), ['뜨는 중', '비어 있음']);
});

test('posts of this week prove the seat; a small blog among them proves it best', () => {
  const posts = [{ kind: 'blog', age: 1, blog: 'x' }, { kind: 'blog', age: 3, blog: 'y' }, { kind: 'blog', age: 6, blog: 'z' }, { kind: 'cafe', age: 1, blog: null }, { kind: 'blog', age: 400, blog: 'o' }];
  const open = judgePage({ read: true, posts }, new Map([['x', 4000], ['y', 90], ['z', null]]));
  assert.equal(open.seat, 'open');
  assert.equal(open.week, 3);
  assert.deepEqual([open.small.age, open.small.visitors], [3, 90]);
  assert.equal(judgePage({ read: true, posts: posts.slice(3) }).seat, 'shut');
  assert.equal(JSON.stringify(open).includes('"y"'), false, 'no blog id leaves the judgement');
});

test('a shut page, a page without products and a cheap product are not shown', () => {
  assert.equal(isWorthWriting(proven('a')), true);
  assert.equal(isWorthWriting(proven('a', { seat: 'shut' })), false);
  assert.equal(isWorthWriting(proven('a', { products: 2 })), false);
  assert.equal(isWorthWriting(proven('a', { price: 3000 })), false);
  assert.equal(isWorthWriting(proven('a', { up: 0.5 })), false, 'the buyers have left');
  assert.equal(isWorthWriting(proven('a', { sold: 0 })), false, 'nobody is seen buying it');
  assert.equal(isWorthWriting(proven('a', { sold: 0, product: { reviews: 300 } })), true, 'a mall that hides purchases, with many reviews');
});

test('proof comes before volume, a falling search goes down, and one product word cannot fill the list', () => {
  const small = { age: 1, visitors: 90 };
  assert.ok(weigh(proven('작은 블로그 증거', { small })) > weigh(proven('검색만 많음', { volume: 20_000 })));
  assert.ok(weigh(proven('오르는 중', { up: 1.6 })) > weigh(proven('내려가는 중', { up: 0.5 })));
  assert.ok(weigh(proven('잘 팔림', { sold: 5000 })) > weigh(proven('덜 팔림', { sold: 20 })));
  const heaters = ['a', 'b', 'c', 'd'].map((name) => proven(`가습기${name}`, { word: '가습기' }));
  assert.equal(arrange([...heaters, proven('도마')]).length, 3);
});

test('a trend question that was dropped is asked once more', async (t) => {
  let asked = 0;
  const data = Array.from({ length: 35 }, (_, i) => ({ period: new Date(NOW - (35 - i) * 86_400_000).toISOString().slice(0, 10), ratio: i >= 28 ? 80 : 40 }));
  t.mock.method(globalThis, 'fetch', async () => { asked += 1; return { status: asked === 1 ? 400 : 200, ok: asked > 1, json: async () => (asked === 1 ? {} : { results: [{ title: '어그부츠', data }] }), text: async () => '' }; });
  const trend = await searchTrend({ hubId: 'a', hubKey: 'b', hubBase: 'https://hub.invalid' }, ['어그부츠'], NOW, { retryAfter: 0 });
  assert.equal(trend.get('어그부츠'), 2);
  assert.equal(asked, 2);
});

test('a line cut in the middle of the answer costs one search, not the whole morning', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({ status: 200, text: async () => { throw new TypeError('terminated'); }, json: async () => { throw new TypeError('terminated'); } }));
  assert.equal(await ask('https://example.invalid', {}, 1000, 'text'), null);
  assert.equal(await openPage('저압냄비', NOW), null);
});
