/**
 * The app looks after the results of the user's own posts by itself (2026-12-29, "작성하면 성과나는걸로").
 *
 * A few times a day: read the blog feed, find posts written for a word that a board carried on that day, keep the facts
 * of that day, and read the rank of the older ones when a week, two weeks and four weeks have passed.
 * The daily pick then orders seats by what worked for this blog (ownSeatOrder).
 *
 * It stays small on purpose: one feed, one board per day that has a new post, and at most CHECK_CAP result pages.
 * A page that cannot be read ends the round. It is not asked again until the next one.
 */
import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { LEWORD_PICK_CATEGORY, summarizeProof } from '../../utils/leword-proof';
import { duePicks, koreaDay, matchOwnPick, plainPostUrl, recentPosts, type BoardWord } from '../../utils/own-pick-match';
import { ownSeatOrder, parsePublishedSeats, type PublishedSeat, type SeatGroup } from '../../utils/published-seats';
import { measureNaverTabRank, NAVER_TABS } from '../../utils/naver-serp-rank';
import { addTrackedPost, fetchBlogPostsFromRss, isExposureBusy, ownBlogRss, readTracked, recordRank } from './exposure-tracking';

const SITE = 'https://leaderspro.kr/data';
const DAY = 24 * 3_600_000;
const ROUND_MS = 6 * 3_600_000;
const CHECK_CAP = 5;
const CHECK_GAP_MS = 4_000;
const SEEN_KEPT = 300;
const GOLDEN_DAYS = 7;

interface State {
  checkedAt?: string;
  seen: Record<string, string>;
  /** The golden board has no archive on the site, so its words are kept here for each day the app saw it. */
  golden?: Record<string, BoardWord[]>;
  /** Posts whose result page could not be read. They wait behind the others, so one of them cannot stop all. */
  unread?: string[];
}
export interface OwnResultsRound { ran: boolean; added: number; checked: number }

const U = (...parts: string[]) => path.join(app.getPath('userData'), ...parts);
const STATE = () => U('exposure-tracking', 'own-results.json');
const SEATS = () => U('daily-pick', 'seat-now.json');

function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T; } catch { return fallback; }
}
function writeJson(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data), 'utf8');
}
async function siteJson(name: string): Promise<any | null> {
  try {
    const response = await fetch(`${SITE}/${name}?t=${Date.now()}`, { signal: AbortSignal.timeout(20_000) });
    return response.ok ? await response.json() : null;
  } catch { return null; }
}

const num = (value: unknown): number | null => (typeof value === 'number' && isFinite(value) ? value : null);
function boardWords(rows: unknown, source: string): BoardWord[] {
  return (Array.isArray(rows) ? rows : []).filter((row) => row?.keyword).map((row) => ({
    keyword: String(row.keyword), source, searchVolume: num(row.searchVolume), documentCount: num(row.documentCount), measuredAt: row.measuredAt,
  }));
}

/** The last seats the site published, as the daily pick downloaded them. */
export const readPublishedSeats = (now = Date.now()): Map<string, PublishedSeat> => parsePublishedSeats(readJson(SEATS(), null), now);
/** The order of seats for this blog: the default one until its own posts say otherwise. */
export const readSeatOrder = (): SeatGroup[] => ownSeatOrder(summarizeProof(readTracked()).bySeat);

function rememberGolden(state: State): Record<string, BoardWord[]> {
  const board = readJson<any>(U('preemption-board', 'board.json'), null);
  const at = String(board?.publishedAt || '');
  const words = Number.isFinite(Date.parse(at)) ? { [koreaDay(at)]: boardWords(board.rows, '황금키워드') } : {};
  return Object.fromEntries(Object.entries({ ...state.golden, ...words }).sort(([a], [b]) => a.localeCompare(b)).slice(-GOLDEN_DAYS));
}

async function addNewPicks(state: State, rss: string, now: number): Promise<number> {
  const posts = recentPosts(await fetchBlogPostsFromRss(rss), state.seen, now);
  if (posts.length === 0) return 0;
  const seats = parsePublishedSeats((await siteJson('seat-now.json')) ?? readJson(SEATS(), null), now);
  const golden = state.golden ?? {};
  const boards = new Map<string, BoardWord[] | null>();
  const boardOf = async (day: string): Promise<BoardWord[] | null> => {
    if (!boards.has(day)) {
      const board = await siteJson(`today-picks-archive/${day}.json`);
      boards.set(day, board ? (board.topics || []).flatMap((topic: any) => boardWords(topic.rows, '추천키워드')) : null);
    }
    return boards.get(day) ?? null;
  };
  let added = 0;
  for (const post of posts) {
    // A post of the morning was often written from the board of the evening before.
    const days = [post.publishedAt, new Date(Date.parse(post.publishedAt) - DAY).toISOString()].map(koreaDay);
    const read = [await boardOf(days[0]), await boardOf(days[1])];
    if (isExposureBusy()) break;
    // The user may have entered this post by hand with a word of their own. One post counts once.
    const known = readTracked().some((row) => row.category === LEWORD_PICK_CATEGORY && plainPostUrl(row.postUrl) === plainPostUrl(post.url));
    const pick = known ? null : matchOwnPick(post, [...read.flatMap((words) => words ?? []), ...days.flatMap((day) => golden[day] ?? [])], seats);
    if (pick && addTrackedPost(pick).success) added += 1;
    // While a board is missing "no match" says nothing. The post is looked at again in the next round.
    if (known || pick || read.every(Boolean)) state.seen[post.url] = new Date(now).toISOString();
  }
  return added;
}

async function readDueRanks(state: State, now: number): Promise<number> {
  const blogTab = NAVER_TABS.find(({ id }) => id === 'blog')!;
  const waiting = new Set(state.unread);
  const due = duePicks(readTracked(), now);
  const queue = [...due.filter((row) => !waiting.has(row.postUrl)), ...due.filter((row) => waiting.has(row.postUrl))];
  let checked = 0;
  for (const row of queue.slice(0, CHECK_CAP)) {
    if (checked > 0) await new Promise((resolve) => setTimeout(resolve, CHECK_GAP_MS));
    const result = await measureNaverTabRank(blogTab, row.keyword, row.postUrl);
    if (isExposureBusy()) break;
    if (!result || result.sampled === 0) {
      waiting.add(row.postUrl);
      break;
    }
    waiting.delete(row.postUrl);
    recordRank(row.keyword, row.postUrl, result.rank);
    checked += 1;
  }
  state.unread = queue.map((row) => row.postUrl).filter((url) => waiting.has(url));
  return checked;
}

let running: Promise<OwnResultsRound> | null = null;
let nextRound = 0;

export function refreshOwnResults({ force = false, ranks = true, now = Date.now() } = {}): Promise<OwnResultsRound> {
  if (running) return running;
  const idle: OwnResultsRound = { ran: false, added: 0, checked: 0 };
  if (!force && (now < nextRound || isExposureBusy())) return Promise.resolve(idle);
  const state = readJson<State>(STATE(), { seen: {} });
  const last = Date.parse(state.checkedAt || '');
  if (!force && now - last < ROUND_MS && now >= last) {
    nextRound = last + ROUND_MS;
    return Promise.resolve(idle);
  }
  // A press of the button only looks for posts. It must not put off the round that reads the ranks.
  if (ranks) nextRound = now + ROUND_MS;
  running = (async () => {
    const rss = ownBlogRss();
    if (!rss) return idle;
    const next: State = { ...state, ...(ranks ? { checkedAt: new Date(now).toISOString() } : {}), seen: { ...state.seen }, golden: rememberGolden(state) };
    const added = await addNewPicks(next, rss, now).catch((error) => { console.warn('[OWN-RESULTS] 새 글을 읽지 못했습니다:', error?.message); return 0; });
    const checked = ranks ? await readDueRanks(next, now) : 0;
    writeJson(STATE(), { ...next, seen: Object.fromEntries(Object.entries(next.seen).slice(-SEEN_KEPT)) });
    return { ran: true, added, checked };
  })().finally(() => { running = null; });
  return running;
}
