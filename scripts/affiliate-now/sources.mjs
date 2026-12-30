/** Everything that is asked over the network. Keys come from the environment (or the app settings on a PC) and are never printed. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import ledgerTools from '../lib/doc-ledger.cjs';
import count from '../lib/naver-search-count.cjs';
import limits from '../lib/naver-search-limits.cjs';
import { readPage } from './page.mjs';

export const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const PHONE = 'Mozilla/5.0 (Linux; Android 14; SM-S921N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const DAY = 86_400_000;

export function readKeys(env = process.env) {
  const file = env.APPDATA ? path.join(env.APPDATA, 'config.json') : '';
  const saved = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const pick = (name, field) => String(env[name] || saved[field] || '').trim();
  return {
    adLicense: pick('NAVER_SEARCH_AD_ACCESS_LICENSE', 'naverSearchAdAccessLicense'),
    adSecret: pick('NAVER_SEARCH_AD_SECRET_KEY', 'naverSearchAdSecretKey'),
    adCustomer: pick('NAVER_SEARCH_AD_CUSTOMER_ID', 'naverSearchAdCustomerId'),
    hubId: pick('NAVER_APIHUB_KEY_ID', 'naverApiHubKeyId'),
    hubKey: pick('NAVER_APIHUB_KEY', 'naverApiHubKey'),
    hubBase: (pick('NAVER_APIHUB_BASE', 'naverApiHubBase') || 'https://naverapihub.apigw.ntruss.com').replace(/\/$/, ''),
    openId: pick('NAVER_CLIENT_ID', 'naverClientId'),
    openSecret: pick('NAVER_CLIENT_SECRET', 'naverClientSecret'),
  };
}

/** One request, body included. A line cut in the middle of the body must cost one answer, not the whole morning: any failure is null. */
export async function ask(url, init, ms, read) {
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
    return response.status === 200 ? await response[read]() : null;
  } catch { return null; }
}

const number = (value) => (typeof value === 'number' ? value : /^[\d,.]+$/.test(String(value)) ? Number(String(value).replace(/,/g, '')) : 0);

async function askRelated(keys, hints) {
  const at = String(Date.now());
  const signature = crypto.createHmac('sha256', keys.adSecret).update(`${at}.GET./keywordstool`).digest('base64');
  const answer = await ask(`https://api.searchad.naver.com/keywordstool?hintKeywords=${encodeURIComponent(hints.join(','))}&showDetail=1`, {
    headers: { 'X-Timestamp': at, 'X-API-KEY': keys.adLicense, 'X-Customer': keys.adCustomer, 'X-Signature': signature },
  }, 20_000, 'json');
  return answer ? answer.keywordList ?? [] : null;
}

/** Product words -> what people really type, with monthly searches. Five words per call, one call at a time. */
export async function relatedSearches(keys, groups, { pause = 700 } = {}) {
  const calls = Object.entries(groups).flatMap(([group, words]) => Array.from({ length: Math.ceil(words.length / 5) }, (_, i) => ({ group, hints: words.slice(i * 5, i * 5 + 5) })));
  const found = new Map();
  let failed = 0;
  for (const { group, hints } of calls) {
    let list = await askRelated(keys, hints);
    if (!list) { await wait(4000); list = await askRelated(keys, hints); }
    if (!list) { failed += 1; continue; }
    for (const row of list) {
      if (found.has(row.relKeyword)) continue;
      found.set(row.relKeyword, {
        keyword: row.relKeyword, group, volume: number(row.monthlyPcQcCnt) + number(row.monthlyMobileQcCnt), competition: row.compIdx,
        adDepth: number(row.plAvgDepth), adClicks: number(row.monthlyAvePcClkCnt) + number(row.monthlyAveMobileClkCnt),
      });
    }
    await wait(pause);
  }
  return { rows: [...found.values()], calls: calls.length, failed };
}

/** The hub first, the older open API second: the same answer from either. Searches keep to one key from 2027-01-25, when NAVER restricts a second one. */
async function askSearch(keys, hubPath, openPath, init = {}, now = Date.now()) {
  const roads = [
    keys.hubId && [`${keys.hubBase}${hubPath}`, { 'X-NCP-APIGW-API-KEY-ID': keys.hubId, 'X-NCP-APIGW-API-KEY': keys.hubKey }],
    keys.openId && [`https://openapi.naver.com${openPath}`, { 'X-Naver-Client-Id': keys.openId, 'X-Naver-Client-Secret': keys.openSecret }],
  ].filter(Boolean);
  const oneKey = hubPath.startsWith('/search/') && limits.searchLimitsApply(now);
  for (const [url, headers] of oneKey ? roads.slice(0, 1) : roads) {
    if (hubPath.startsWith('/search/') && !count.takeSearch(now)) return null;
    const answer = await ask(url, { ...init, headers: { ...headers, ...init.headers } }, 12_000, 'json');
    if (answer) return answer;
  }
  return null;
}

/** From 2027-01-25 NAVER answers 5,000 searches a day for all boards together; this one takes at most so many. */
const CALLS_AFTER_LIMITS = 250;

/**
 * How many blog posts exist for each search. Four at a time; a word that got no answer is left out, never counted as zero.
 * From 2027-01-25 NAVER says no more than "200": bigger counts come from the ledger with their day, and a word that is in neither is left out.
 */
export async function countPosts(keys, rows, { ledger = ledgerTools.readLedger(), now = Date.now() } = {}) {
  const limited = limits.searchLimitsApply(now);
  const known = rows.map((row) => [row, ledgerTools.ledgerCount(ledger, row.keyword, now)]);
  const unknown = known.filter(([, count]) => !count).map(([row]) => row);
  const queue = limited ? unknown.sort((a, b) => b.volume - a.volume).slice(0, CALLS_AFTER_LIMITS) : unknown;
  const counted = known.filter(([, count]) => count).map(([row, { docs, at }]) => ({ ...row, docs, docsAt: at }));
  await Promise.all([1, 2, 3, 4].map(async () => {
    while (queue.length) {
      const row = queue.shift();
      const query = encodeURIComponent(row.keyword);
      const answer = await askSearch(keys, `/search/v1/blog?query=${query}&display=1`, `/v1/search/blog.json?query=${query}&display=1`, {}, now);
      const total = Number(answer?.total);
      if (Number.isFinite(total) && !limits.isTotalCapped(total, now)) counted.push({ ...row, docs: total });
      await wait(60);
    }
  }));
  return counted;
}

const dateBefore = (now, days) => new Date(now + 9 * 3_600_000 - days * DAY).toISOString().slice(0, 10);
const average = (numbers) => (numbers.length ? numbers.reduce((sum, value) => sum + value, 0) / numbers.length : 0);

/** Last 7 days against the 28 before: 1.3 = searched 30% more than usual. No answer = null. */
export async function searchTrend(keys, words, now, { retryAfter = 1500 } = {}) {
  const trend = new Map();
  for (let i = 0; i < words.length; i += 5) {
    const body = JSON.stringify({ startDate: dateBefore(now, 35), endDate: dateBefore(now, 1), timeUnit: 'date', keywordGroups: words.slice(i, i + 5).map((word) => ({ groupName: word, keywords: [word] })) });
    const question = () => askSearch(keys, '/search-trend/v1/search', '/v1/datalab/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    let answer = await question();
    // The service drops a question now and then; half the list went unanswered on the first day.
    if (!answer) { await wait(retryAfter); answer = await question(); }
    for (const result of answer?.results ?? []) {
      const byDay = new Map(result.data.map(({ period, ratio }) => [period, ratio]));
      const span = (from, to) => average(Array.from({ length: to - from + 1 }, (_, n) => byDay.get(dateBefore(now, from + n)) ?? 0));
      const usual = span(8, 35);
      trend.set(result.title, usual > 0 ? Math.round(span(1, 7) / usual * 100) / 100 : null);
    }
    await wait(150);
  }
  return trend;
}

/** The first page a phone shows. null = refused or empty. */
export async function openPage(keyword, now) {
  const html = await ask(`https://m.search.naver.com/search.naver?query=${encodeURIComponent(keyword)}`, { headers: { 'User-Agent': PHONE, 'Accept-Language': 'ko-KR,ko;q=0.9' } }, 15_000, 'text');
  const page = readPage(html, now);
  return page.read ? page : null;
}

/** Public daily visitors of a blog, averaged over the finished days. null = the blog hides it. */
export async function dailyVisitors(blog) {
  const xml = await ask(`https://blog.naver.com/NVisitorgp4Ajax.nhn?blogId=${encodeURIComponent(blog)}`, {}, 6000, 'text');
  if (!xml) return null;
  // The last number is today, still counting: it is left out.
  const days = [...xml.matchAll(/cnt="(\d+)"/g)].map((mark) => Number(mark[1])).slice(0, 4);
  return days.length ? Math.round(average(days)) : null;
}
