/**
 * Which of my new posts were written for a word that a LEWORD board carried on that day?
 *
 * Until now the pick facts were kept only when the user pasted the address of the post by hand, and nobody did: the
 * record had 319 rows and not one of them could say whether a recommended word works. The blog feed already lists every
 * new post, so the app can see it by itself.
 */
import { LEWORD_PICK_CATEGORY, startOf, type PickFacts, type TrackedLike } from './leword-proof';
import { naverPostKey } from './naver-serp-rank';
import { SEAT_TRUST_MS, seatKey, type PublishedSeat } from './published-seats';

const DAY = 24 * 3_600_000;
/** The site keeps seven days of boards, so a post older than this has no board to compare with. */
export const MATCH_DAYS = 6;
/** A rank is read a week, two weeks and four weeks after the post. */
export const CHECK_DAYS: readonly number[] = [7, 14, 28];

export interface FeedPost { url: string; title: string; publishedAt: string }
export interface BoardWord { keyword: string; source: string; searchVolume: number | null; documentCount: number | null; measuredAt?: string }
export interface OwnPick { keyword: string; postUrl: string; postTitle: string; category: string; postedAt: string; foundByApp: true; pick: PickFacts }

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Every part of the word must be in the title. One short word alone says too little about what the post is for. */
export function titleCarries(keyword: string, title: string): boolean {
  const whole = plain(keyword);
  const text = plain(title);
  if (whole.length < 4 || !text) return false;
  if (text.includes(whole)) return true;
  const parts = keyword.split(/\s+/).map(plain).filter(Boolean);
  return parts.length >= 2 && parts.every((part) => part.length >= 2 && text.includes(part));
}

/** The feed adds "?fromRss=true" to an address the user pastes without it. One post, one address. */
export const plainPostUrl = (url: string): string => {
  const key = naverPostKey(url);
  return key ? `https://blog.naver.com/${key.slice(0, key.lastIndexOf('_'))}/${key.slice(key.lastIndexOf('_') + 1)}` : url;
};

export const koreaDay = (iso: string): string => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 10);

export function recentPosts(posts: readonly FeedPost[], seen: Readonly<Record<string, string>>, now: number): FeedPost[] {
  return posts.filter(({ url, publishedAt }) => {
    const age = now - Date.parse(publishedAt);
    return !seen[url] && age >= -DAY && age <= MATCH_DAYS * DAY;
  });
}

/** One word for one post: the longest word the title carries says most precisely what the post was written for. */
export function matchOwnPick(post: FeedPost, words: readonly BoardWord[], seats: ReadonlyMap<string, PublishedSeat>): OwnPick | null {
  const best = words.filter(({ keyword }) => titleCarries(keyword, post.title))
    .sort((a, b) => plain(b.keyword).length - plain(a.keyword).length)[0];
  if (!best) return null;
  const seat = seats.get(seatKey(best.keyword));
  // A page opened after the post may show the post itself. Only the page from before it says what the post was up against.
  const before = seat ? Date.parse(post.publishedAt) - Date.parse(seat.at) : -1;
  const seatThen = seat && before >= 0 && before <= SEAT_TRUST_MS ? seat : null;
  return {
    keyword: best.keyword, postUrl: plainPostUrl(post.url), postTitle: post.title, category: LEWORD_PICK_CATEGORY,
    postedAt: post.publishedAt, foundByApp: true,
    pick: {
      source: best.source, searchVolume: best.searchVolume, documentCount: best.documentCount,
      seat: seatThen ? seatThen.label : null, facing: null,
      measuredAt: seatThen ? seatThen.at : best.measuredAt || post.publishedAt,
    },
  };
}

/** Picks whose week, two weeks or four weeks have come and that were not read since. The longest waiting first. */
export function duePicks<T extends TrackedLike>(rows: readonly T[], now: number): T[] {
  const dueAt = (row: T): number | null => {
    const start = startOf(row);
    const reached = CHECK_DAYS.map((days) => start + days * DAY).filter((at) => at <= now).pop();
    if (row.category !== LEWORD_PICK_CATEGORY || reached === undefined) return null;
    return (row.history || []).some(({ checkedAt }) => Date.parse(checkedAt || '') >= reached) ? null : reached;
  };
  return rows.map((row) => ({ row, at: dueAt(row) })).filter((item): item is { row: T; at: number } => item.at !== null)
    .sort((a, b) => a.at - b.at).map(({ row }) => row);
}
