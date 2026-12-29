'use strict';
/**
 * Material for the angle packs (2026-12-25): the benchmark posts' own text, recent news about the subject, and what people
 * type into the search box. Everything is fetched here so the writing model needs no tools and each fact has an address.
 *
 * Nothing in this file throws for one missing page: a card is simply given less material.
 */
const { suggestionsFor } = require('./enrich-benchmark-guides.js');
const { searchLimitsApply } = require('./lib/naver-search-limits.cjs');

const POST_CAP = 3;
const POST_CHARS = 2000;
const NEWS_CAP = 10;
const PHONE = { 'user-agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/143 Mobile Safari/537.36', referer: 'https://m.blog.naver.com/' };
const ENTITY = { nbsp: ' ', quot: '"', amp: '&', lt: '<', gt: '>', apos: "'" };

const decode = (text) => String(text || '').replace(/&(?:(nbsp|quot|amp|lt|gt|apos)|#(x[0-9a-f]{1,5}|\d{1,6}));/gi, (hit, name, code) => {
  if (name) return ENTITY[name.toLowerCase()];
  const point = /^x/i.test(code) ? parseInt(code.slice(1), 16) : Number(code);
  return point > 31 && point < 0x110000 ? String.fromCodePoint(point) : ' ';
});
const plain = (html) => decode(String(html || '')
  .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ')
  .replace(/<\/(p|div|li|h\d)>/g, '\n').replace(/<[^>]+>/g, ' '))
  .replace(/[ \t\u200b-\u200d\ufeff]+/g, ' ').replace(/(\s*\n\s*)+/g, '\n').trim();

/** The post's own text from the mobile page. '' when the page cannot be read. */
function bodyOf(html) {
  const page = String(html || '');
  const at = page.indexOf('se-main-container');
  const open = at < 0 ? -1 : page.indexOf('>', at);
  if (open < 0) return '';
  return plain(page.slice(open + 1, open + 400_000)).split('\n').filter((line) => line.length > 1).join('\n').slice(0, POST_CHARS);
}

async function readPost(url, fetchImpl = fetch) {
  const hit = /^https:\/\/(?:m\.)?blog\.naver\.com\/([A-Za-z0-9_-]+)\/(\d+)/.exec(String(url || ''));
  if (!hit) return '';
  try {
    const res = await fetchImpl(`https://m.blog.naver.com/PostView.naver?blogId=${hit[1]}&logNo=${hit[2]}`, { headers: PHONE, signal: AbortSignal.timeout(15_000) });
    return res.ok ? bodyOf(await res.text()) : '';
  } catch { return ''; }
}

/** Words of a query that a news item must share, so a loose match does not become a "fact" of this subject. */
function sharesQuery(query, title, text) {
  const words = String(query).split(/\s+/).map((word) => word.replace(/[^0-9A-Za-z가-힣]/g, '')).filter((word) => word.length >= 2);
  const hay = `${title} ${text}`.replace(/\s+/g, '');
  const found = words.filter((word) => hay.includes(word)).length;
  return words.length > 0 && found >= Math.min(2, words.length);
}

/** One news search. `search` takes a query and returns the API's items; a failure gives no news, never a guess. */
async function newsFor(queries, search) {
  const out = []; const seen = new Set();
  for (const query of queries) {
    let items = [];
    try { items = await search(query); } catch { items = []; }
    let taken = 0;
    for (const item of Array.isArray(items) ? items : []) {
      const title = plain(item && item.title); const text = plain(item && item.description);
      const url = String((item && (item.originallink || item.link)) || '');
      const key = title.replace(/[^0-9A-Za-z가-힣]/g, '').slice(0, 18);
      if (!/^https?:\/\//.test(url) || !title || seen.has(key) || !sharesQuery(query, title, text)) continue;
      seen.add(key); taken += 1;
      const at = Date.parse(String((item && item.pubDate) || ''));
      out.push({ title: title.slice(0, 120), text: text.slice(0, 260), url, ...(Number.isFinite(at) ? { at: new Date(at).toISOString() } : {}) });
      if (taken >= Math.ceil(NEWS_CAP / queries.length)) break;
    }
  }
  return out.slice(0, NEWS_CAP);
}

/**
 * The searches worth making: the terms the writing guide picked (real autocomplete terms), else the head of the keyword.
 * From 2027-01-25 all boards share 5,000 searches a day, so a card then gets its best term only.
 */
function newsQueries(card, now = Date.now()) {
  const picked = (card.searchTargets || []).filter(Boolean).slice(0, searchLimitsApply(now) ? 1 : 3);
  return picked.length ? picked : [String(card.keyword || '').split(/\s+/).slice(0, 3).join(' ')].filter(Boolean);
}

/** Gathers one card's material. `card`: { id, keyword, category, title, sources, searchTargets }. */
async function materialFor(card, { search, fetchImpl = fetch, suggest = suggestionsFor, wait = 700 } = {}) {
  const posts = [];
  for (const source of (card.sources || []).slice(0, POST_CAP)) {
    if (posts.length) await new Promise((done) => setTimeout(done, wait));
    const text = (await readPost(source.url, fetchImpl)) || String(source.summary || '').slice(0, 400);
    if (text) posts.push({ title: String(source.title || '').slice(0, 160), url: source.url, ...(source.publishedAt ? { at: source.publishedAt } : {}), text });
  }
  const [news, suggestions] = await Promise.all([newsFor(newsQueries(card), search), suggest((card.searchTargets || [])[0] || card.keyword)]);
  return { id: card.id, keyword: card.keyword, category: card.category, title: card.title, posts, news, suggestions: [...new Set([...(card.searchTargets || []), ...suggestions])].slice(0, 12) };
}

module.exports = { bodyOf, readPost, newsFor, newsQueries, materialFor, sharesQuery };
