/**
 * Opens the first page of the searches on the golden and recommended boards, a part of them each round, and notes whether posts of this week are on it.
 *   node scripts/seat-now/run.mjs --data=site/spa/public/data [--open=200] [--minutes=16]
 * Its own file, joined on the screen by the search itself: the boards keep their own files and rounds.
 */
import fs from 'node:fs';
import path from 'node:path';
import { WEEK } from '../affiliate-now/rules.mjs';
import count from '../lib/naver-search-count.cjs';
import limits from '../lib/naver-search-limits.cjs';
import { ask, dailyVisitors, openPage, readKeys, wait } from '../affiliate-now/sources.mjs';
import { aimedThisWeek, dropUnlisted, judgeSeat, listedKeywords, pickDue, todaysWords } from './rules.mjs';

const option = (name, fallback) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.split('=').slice(1).join('=') ?? fallback;
const say = (line) => process.stdout.write(`${line}\n`);
const REFUSALS = 3;
/** Between two pages. On 2026-12-24 Naver refused after about 380 pages in 14 minutes, so a round opens half of that, slower. */
const PAUSE = 2200;

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

/**
 * The newest 100 posts that match. The open API first: the hub has a daily limit that the other boards need. null = no answer.
 * From 2027-01-25 all boards share one key (a second one is restricted), and only the 20 best matches can be asked for: "did anyone aim at it this week" came out the same for 59 of 60 searches.
 */
async function newestPosts(keys, keyword) {
  const query = `query=${encodeURIComponent(keyword)}&display=100&sort=date`;
  const roads = [
    keys.openId && [`https://openapi.naver.com/v1/search/blog.json?${query}`, { 'X-Naver-Client-Id': keys.openId, 'X-Naver-Client-Secret': keys.openSecret }],
    keys.hubId && [`${keys.hubBase}/search/v1/blog?${query}`, { 'X-NCP-APIGW-API-KEY-ID': keys.hubId, 'X-NCP-APIGW-API-KEY': keys.hubKey }],
  ].filter(Boolean);
  for (const [url, headers] of limits.searchLimitsApply() ? roads.slice(-1) : roads) {
    if (!count.takeSearch()) return null;
    const answer = await ask(limits.withinSearchLimits(url), { headers }, 12_000, 'json');
    if (Array.isArray(answer?.items)) return answer.items;
  }
  return null;
}

/** From 2027-01-25 all boards share 5,000 searches a day. A page that needs one after that stays unmeasured until the next round. */
const CALLS_AFTER_LIMITS = 20;
let calls = 0;

async function measure(keys, keyword, page, now) {
  const fresh = page.posts.filter(({ blog, age }) => blog && age !== null && age <= WEEK).map(({ blog }) => blog);
  const visitors = new Map(await Promise.all([...new Set(fresh)].slice(0, 8).map(async (blog) => [blog, await dailyVisitors(blog)])));
  const allowed = !limits.searchLimitsApply(now) || calls < CALLS_AFTER_LIMITS;
  if (!fresh.length && allowed) calls += 1;
  const items = fresh.length || !allowed ? null : await newestPosts(keys, keyword);
  return judgeSeat(page, visitors, items && aimedThisWeek(items, keyword, now));
}

/** One page at a time, slowly; three refusals in a row end the round and what was measured is kept. */
async function openAll(keys, keywords, until) {
  const seats = {};
  let refused = 0;
  for (const keyword of keywords) {
    if (Date.now() > until || refused >= REFUSALS) break;
    const now = Date.now();
    const page = await openPage(keyword, now);
    if (!page) { refused += 1; await wait(8000); continue; }
    refused = 0;
    const seat = await measure(keys, keyword, page, now);
    if (seat) seats[keyword] = { ...seat, at: new Date(now).toISOString() };
    await wait(PAUSE + Math.random() * 800);
  }
  return { seats, stopped: refused >= REFUSALS };
}

async function main() {
  const data = option('data', '');
  if (!data) throw new Error('--data is required');
  const started = Date.now();
  const best = readJson(path.join(data, 'today-best.json'));
  const listed = listedKeywords(readJson(path.join(data, 'preemption-board.json')), readJson(path.join(data, 'today-picks.json')), best);
  if (!listed.length) throw new Error('the boards are empty');
  const out = path.join(data, 'seat-now.json');
  const before = readJson(out)?.seats ?? {};
  const due = pickDue(listed, before, started, Number(option('open', 200)), todaysWords(best));
  if (!due.length) { say('every search was measured today'); return; }

  const { seats, stopped } = await openAll(readKeys(), due, started + Number(option('minutes', 16)) * 60_000);
  const count = (name) => Object.values(seats).filter(({ seat }) => seat === name).length;
  const done = Object.keys(seats).length;
  say(`listed ${listed.length}, due ${due.length} -> measured ${done}${stopped ? ' (stopped: refused)' : ''}: open ${count('open')} / narrow ${count('narrow')} / quiet ${count('quiet')} / shut ${count('shut')}, small blog ${Object.values(seats).filter(({ small }) => small).length}`);
  if (!done) throw new Error('nothing could be measured: the file is left as it was');
  fs.writeFileSync(out, `${JSON.stringify({ schemaVersion: 1, builtAt: new Date().toISOString(), seats: dropUnlisted({ ...before, ...seats }, listed, started) })}\n`);
}

main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
