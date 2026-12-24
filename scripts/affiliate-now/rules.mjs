/** Pure rules of "write this today": which searches to open, what the first page proves, in what order they are shown. */
import { seasonOf } from './season.mjs';

export const flat = (text) => String(text ?? '').replace(/\s+/g, '').toLowerCase();
const BUYING = /추천|비교|순위|가격|후기|리뷰|가성비|내돈내산|장단점|사이즈|선물/;
/** Searches a commission link cannot serve: places, repairs, jobs, recipes, second hand, medicines, alcohol, stores by name. */
const NOT_FOR_SALE = /중고|렌탈|대여|수리|A\/?S센터|서비스센터|고객센터|매장|아울렛|백화점|채용|알바|부업|멜라토닌|무료|다운로드|만들기$|레시피|효능|부작용|뜻$|로고|도면|시공|업체|창업|도매|공장|주식|주가|담배|액상|맥주|소주|위스키|콘돔|성인용|처방|병원|약국|모텔|호텔|펜션|맛집|근처|축제|시세|쿠팡|다이소|올리브영|이케아|코스트코|이마트|당근마켓|번개장터|공식몰|홈페이지|나무위키|단속|의무/i;
export const isBuying = (keyword) => BUYING.test(keyword);

/** Related searches -> candidates: enough searches, something one can buy, and not a season that is over. */
export function pickCandidates(related, words, { now, minVolume = 500, maxVolume = 80_000 }) {
  const nouns = [...words.keys()].sort((a, b) => b.length - a.length);
  return related.flatMap((row) => {
    const key = flat(row.keyword);
    if (row.volume < minVolume || row.volume > maxVolume || !/[가-힣]/.test(key) || NOT_FOR_SALE.test(row.keyword)) return [];
    const season = seasonOf(key, now);
    if (season === 'over') return [];
    const word = nouns.find((noun) => key.includes(noun)) ?? null;
    // A brand or model name has no product word in it: kept only when many advertisers buy it, and the page must prove products.
    if (!word && !(row.competition !== '낮음' && row.adDepth >= 8 && row.adClicks >= 20)) return [];
    return [{ keyword: row.keyword, volume: row.volume, group: row.group, word, season, buying: isBuying(row.keyword) }];
  });
}

/** The biggest searches of every group: document counts cost one request each. */
export function pickToCount(candidates, perGroup) {
  const used = new Map();
  return [...candidates].sort((a, b) => b.volume - a.volume).filter(({ group }) => {
    const n = used.get(group) ?? 0;
    used.set(group, n + 1);
    return n < perGroup;
  });
}

const ratio = (row) => row.docs / row.volume;

/** Which searches get their first page opened: fewer documents than searches first, then the closest, then buying words. */
export function pickToOpen(counted, limit) {
  const rows = counted.filter((row) => row.docs > 0).sort((a, b) => ratio(a) - ratio(b));
  const golden = rows.filter((row) => ratio(row) < 1);
  const buying = rows.filter((row) => ratio(row) >= 1 && row.buying && row.volume >= 700).slice(0, Math.floor(limit * 0.15));
  const near = rows.filter((row) => ratio(row) >= 1 && ratio(row) < 6 && !buying.includes(row));
  return [...golden.slice(0, limit - buying.length), ...buying, ...near].slice(0, limit);
}

const middle = (numbers) => (numbers.length ? [...numbers].sort((a, b) => a - b)[Math.floor(numbers.length / 2)] : null);
export const WEEK = 7;
export const SMALL_BLOG = 300;

/** Things sold for the product, not the product: "호환 쿠션", "리필", "커버". */
const PART = /호환|리필|전용|커버|부품|케이스|필터|교체용|보호필름|스티커|풋머프/;

/** How much of the search word is in the product name, by pairs of letters: "저압냄비" in "알텐바흐 저압냄비 11L" = 1. */
export function likeness(keyword, name) {
  const word = flat(keyword).replace(BUYING, '');
  const text = flat(name);
  if (word.length < 2) return 0;
  const pairs = Array.from({ length: word.length - 1 }, (_, i) => word.slice(i, i + 2));
  return pairs.filter((pair) => text.includes(pair)).length / pairs.length;
}

/** The product shown on the card: what was searched, not an ad, not a spare part, around the usual price, the most reviewed. */
export function pickProduct(products, keyword) {
  const real = products.filter((product) => !product.ad && !product.adult);
  const whole = real.filter((product) => PART.test(keyword) || !PART.test(product.name));
  const same = whole.filter((product) => likeness(keyword, product.name) >= 0.6);
  const pool = same.length >= 5 ? same : whole;
  const price = middle(pool.map((product) => product.price));
  const usual = (same.length ? same : whole).filter((product) => product.price >= price * 0.4 && product.price <= price * 2.5);
  const product = [...usual].sort((a, b) => b.reviews - a.reviews)[0] ?? null;
  return { count: real.length, price, product, category: commonest(real.map(({ category }) => category)) };
}

function commonest(values) {
  const tally = new Map();
  for (const value of values.filter(Boolean)) tally.set(value, (tally.get(value) ?? 0) + 1);
  return [...tally].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

/**
 * What the first page proves. `visitors` maps a blog id to its public daily visitors (missing = the blog hides it).
 * open: 3 or more posts of the last week are on the page. narrow: 1 or 2. shut: none, a new post has no example to follow.
 */
export function judgePage(page, visitors = new Map()) {
  if (!page?.read) return null;
  const seats = page.posts.map(({ kind, age, blog }) => ({ kind, age, visitors: blog ? visitors.get(blog) ?? null : null }));
  const fresh = seats.filter((seat) => seat.kind === 'blog' && seat.age !== null && seat.age <= WEEK);
  const small = fresh.filter((seat) => seat.visitors !== null && seat.visitors > 0 && seat.visitors <= SMALL_BLOG)
    .sort((a, b) => a.age - b.age || a.visitors - b.visitors)[0] ?? null;
  return { seats, week: fresh.length, small, seat: fresh.length >= 3 ? 'open' : fresh.length ? 'narrow' : 'shut' };
}

const MIN_PRICE = 8_000;
/** Only what can be sold and can be entered. */
export const isWorthWriting = (row) => row.seat !== 'shut' && row.products >= 5 && row.price >= MIN_PRICE;

/** Bigger = write first. Proof comes first, then searches, price and few documents; a falling search goes down. */
export function weigh(row) {
  const proof = (row.seat === 'open' ? 4 : 0) + (row.small ? 4 : 0) + Math.min(row.week, 6) * 0.25;
  const money = Math.log2(row.volume / 500) * 0.6 + Math.log2(row.price / MIN_PRICE) * 0.6;
  const room = Math.max(-2, Math.min(2, Math.log2(row.volume / row.docs)));
  const timing = (row.season ? 1.2 : 0) + (row.up === null ? 0 : Math.max(-2, Math.min(2, Math.log2(Math.max(row.up, 0.1)) * 2)));
  return proof + money + room + timing;
}

/** Final order: heaviest first, at most two per product word and `perCategory` per category, so the list is not all humidifiers. */
export function arrange(rows, { limit = 60, perWord = 2, perCategory = 10 } = {}) {
  const words = new Map();
  const categories = new Map();
  return [...rows].sort((a, b) => weigh(b) - weigh(a)).filter((row) => {
    const word = row.word ?? flat(row.keyword).slice(0, 3);
    if ((words.get(word) ?? 0) >= perWord || (categories.get(row.category) ?? 0) >= perCategory) return false;
    words.set(word, (words.get(word) ?? 0) + 1);
    categories.set(row.category, (categories.get(row.category) ?? 0) + 1);
    return true;
  }).slice(0, limit);
}
