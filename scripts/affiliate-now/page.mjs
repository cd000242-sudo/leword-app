/**
 * Reads one mobile Naver result page - the page a searcher really sees.
 *
 * Why this page: "documents / searches" says how many posts exist, not whether a new one can get in. On this page every
 * post carries its date, so posts written in the last days prove that new posts are let in; an old set proves the opposite.
 * The shopping block of the same page carries real products (name, price, reviews, link), so no login is needed.
 */
const ENTITIES = { quot: '"', amp: '&', lt: '<', gt: '>', nbsp: ' ', apos: "'" };
export const plain = (html) => String(html ?? '')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
  .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
  .replace(/&([a-z]+);/g, (whole, name) => ENTITIES[name] ?? whole)
  .replace(/\s+/g, ' ')
  .trim();

/** "3시간 전" · "어제" · "2주 전" · "2026.12.01." -> days. Anything else is null (unknown is not 0). */
export function daysAgo(token, now = Date.now()) {
  const text = String(token ?? '').trim();
  const spoken = text.match(/^(\d+)\s*(초|분|시간|일|주|개월|년)\s*전$/);
  if (spoken) return Math.round(Number(spoken[1]) * { 초: 0, 분: 0, 시간: 1 / 24, 일: 1, 주: 7, 개월: 30, 년: 365 }[spoken[2]] * 10) / 10;
  if (text === '방금 전') return 0;
  if (text === '어제') return 1;
  const dated = text.match(/^(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.?$/);
  if (!dated) return null;
  const at = Date.parse(`${dated[1]}-${dated[2].padStart(2, '0')}-${dated[3].padStart(2, '0')}T00:00:00+09:00`);
  return Number.isFinite(at) ? Math.max(0, Math.floor((now - at) / 86_400_000)) : null;
}

const hostOf = (url) => (/\bblog\.naver\.com\//.test(url) ? 'blog' : /\bcafe\.naver\.com\//.test(url) ? 'cafe' : 'other');

/** Posts in page order: kind, age in days and (blogs only) the blog id used to look up its public visitor count. */
export function readPosts(html, now = Date.now()) {
  const seen = new Set();
  const posts = [];
  for (const mark of html.matchAll(/<a[^>]*href="([^"]+)"[^>]*data-heatmap-target="articleSourceJSX_createdDate"[^>]*>(.*?)<\/a>/gs)) {
    const url = plain(mark[1]);
    if (seen.has(url)) continue;
    seen.add(url);
    const kind = hostOf(url);
    const blog = kind === 'blog' ? url.match(/blog\.naver\.com\/([A-Za-z0-9_-]+)\/\d+/)?.[1] ?? null : null;
    posts.push({ kind, age: daysAgo(plain(mark[2]), now), blog });
  }
  return posts;
}

/** The JSON object that starts at `from`, cut at its matching brace (strings skipped). */
function jsonAt(text, from) {
  let depth = 0;
  let quoted = false;
  for (let i = from; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '\\') i += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(from, i + 1);
    }
  }
  return '';
}

const whole = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Math.round(Number(value)) : null);

function toProduct(data) {
  const price = whole(data.shoppingExtraInfo?.discountedKRWSalePrice ?? data.discountedSalePrice ?? data.salePrice);
  // Sellers put notices in front of the name: "[N배송] [1+1] ...".
  const name = plain(data.productName).replace(/^(?:\s*[[(【][^\])】]*[\])】])+\s*/, '');
  if (!name || !price) return null;
  const link = String(data.productUrl?.mobileUrl || data.productUrl?.pcUrl || '');
  return {
    name,
    price,
    reviews: whole(data.totalReviewCount) ?? 0,
    // The number Naver prints as "구매 1,069". Many malls hide it: 0 means "not shown", never "not sold".
    sold: whole(data.purchaseCount) ?? 0,
    score: Number(data.averageReviewScore) || null,
    mall: plain(data.mallName),
    image: String(data.images?.[0]?.imageUrl || ''),
    // Ad links count clicks for the advertiser: only the plain product address is kept.
    url: /^https:\/\/(?:m\.)?(?:smartstore|brand|shopping|search\.shopping)\.naver\.com\//.test(link) ? link.split('?')[0] : '',
    ad: data.sourceType === 'AD',
    adult: data.isAdultContentRestricted === true,
    category: String(data.lCatId || ''),
  };
}

/** Calls `visit` for every object that is a product, wherever the block keeps it: Naver changes the block, not the product. */
function eachProduct(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (typeof node.productName === 'string') { visit(node); return; }
  for (const child of Object.values(node)) eachProduct(child, visit);
}

/** Every product of the shopping blocks, ads included (marked), first appearance wins. */
export function readProducts(html) {
  const products = new Map();
  for (const mark of html.matchAll(/_INITIAL_STATE\s*=\s*(?=\{)/g)) {
    let state;
    try { state = JSON.parse(jsonAt(html, mark.index + mark[0].length)); } catch { continue; }
    eachProduct(state?.initProps, (data) => {
      const product = toProduct(data);
      if (product && !products.has(product.name)) products.set(product.name, product);
    });
  }
  return [...products.values()];
}

/** `read: false` = not a real result page (blocked, empty): nothing may be concluded from it. */
export function readPage(html, now = Date.now()) {
  const text = String(html ?? '');
  return { read: text.length > 100_000 && /네이버 검색/.test(text), posts: readPosts(text, now), products: readProducts(text) };
}
