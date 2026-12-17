/**
 * 홈판 상위 이력 블로그(2026-10-27) — 어드바이저 하루 기록에서 블로그별 "홈판 상위에 처음 잡힌 날" 목록을 뽑는다.
 *
 * 25일치 실측에서 홈판 상위를 가른 가장 강한 신호가 블로그 이력이었다(상위 3회+ 블로그 2.93% vs 없음 0.09%).
 * 판 수집(CI)은 이 PC 의 어드바이저 기록을 못 보므로, 앱이 이 꼴로 뽑아 leword-app `data/homefeed-top-blogs.json` 에 올린다.
 * 꼴은 scripts/homefeed-top-blogs.cjs(손으로 뽑을 때 쓰는 CLI)와 같다 — 테스트가 둘을 맞대 잠근다.
 * 전체 홈판 순위와 개별 게시물을 대조할 때는 글 주소의 해시, 관측일, 순위만 추가한다.
 */
import { createHash } from 'node:crypto';

export interface PublicRankKey { hash: string; day: string; rank: number }

export interface HomefeedTopBlogsPayload {
  generatedAt: string;
  source: 'creator-advisor homefeed top';
  window: { from: string | null; to: string | null };
  blogCount: number;
  postCount: number;
  blogs: Record<string, string[]>;
  publicRankKeys?: PublicRankKey[];
}

interface DailyLike {
  day?: string;
  homefeedTitles?: { url?: string }[];
  homefeedWeek?: { url?: string; day?: string; rank?: number }[];
}

const DAY_MS = 86_400_000;
const KST = 9 * 3_600_000;
const PER_DAY = 20;
const DAYS = 7;

// Must match dailyProof.canonicalPostUrl in the site. Credentials, hosts other
// than Naver Blog, path traversal and ambiguous post identities are rejected.
function publicPost(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  const input = raw.trim();
  if (/[\s\\\u0000-\u001f\u007f]/u.test(input)) return null;
  const match = /^https?:\/\/(?:m\.)?blog\.naver\.com\/([^?#]*)(?:\?([^#]*))?(?:#.*)?$/i.exec(input);
  if (!match) return null;
  const path = /^([a-z0-9_-]{1,50})\/([1-9]\d{0,19})\/?$/i.exec(match[1]);
  if (path) return 'https://blog.naver.com/' + path[1].toLowerCase() + '/' + path[2];
  if (!/^PostView\.(?:naver|nhn)$/i.test(match[1])) return null;
  const query = new URLSearchParams(match[2]);
  const ids = query.getAll('blogId'), numbers = query.getAll('logNo');
  if (ids.length !== 1 || numbers.length !== 1 ||
      !/^[a-z0-9_-]{1,50}$/i.test(ids[0]) || !/^[1-9]\d{0,19}$/.test(numbers[0])) return null;
  return 'https://blog.naver.com/' + ids[0].toLowerCase() + '/' + numbers[0];
}

export const blogOfUrl = (url: string): string | null => publicPost(url)?.split('/')[3] ?? null;

function calendarDay(day: unknown): day is string {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const date = Date.parse(day);
  return Number.isFinite(date) && new Date(date).toISOString().slice(0, 10) === day;
}

/** Only the global mainInflowContentRanks rows have an explicit rank and day.
 * Do not infer a position from an array index or inspect any user's own posts. */
function publicRankKeys(dailies: readonly (DailyLike | null | undefined)[], now: Date): PublicRankKey[] {
  const today = Math.floor((now.getTime() + KST) / DAY_MS) * DAY_MS;
  const byPosition = new Map<string, PublicRankKey>();
  for (const daily of dailies) {
    if (!Array.isArray(daily?.homefeedWeek)) continue;
    for (const row of daily.homefeedWeek.slice(0, PER_DAY * DAYS)) {
      if (!calendarDay(row?.day) || typeof row.rank !== 'number'
        || !Number.isInteger(row.rank) || row.rank < 1 || row.rank > PER_DAY) continue;
      const { day, rank } = row;
      const time = Date.parse(day);
      if (time >= today || time < today - DAYS * DAY_MS) continue;
      const url = publicPost(row.url);
      if (!url) continue;
      const hash = createHash('sha256').update(url).digest('hex');
      byPosition.set(day + '/' + rank, { hash, day, rank });
    }
  }
  const seen = new Set<string>();
  return [...byPosition.values()]
    .sort((a, b) => b.day.localeCompare(a.day) || a.rank - b.rank)
    .filter(({ day, hash }) => {
      const id = day + hash;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
}

/** 어드바이저 하루 기록들 → { 블로그: 상위에 처음 잡힌 날 목록(글마다 한 번) } */
export function topBlogsFromDailies(dailies: readonly (DailyLike | null | undefined)[]): Record<string, string[]> {
  const firstDay = new Map<string, string>();
  for (const daily of dailies) {
    if (!daily || typeof daily !== 'object') continue;
    const rows = [
      ...(Array.isArray(daily.homefeedTitles) ? daily.homefeedTitles.map((t) => ({ ...t, day: daily.day })) : []),
      ...(Array.isArray(daily.homefeedWeek) ? daily.homefeedWeek : []),
    ];
    for (const r of rows) {
      // 같은 글이 대소문자 · 모바일 주소로 따로 세지지 않게(블로그 아이디는 대소문자를 가리지 않는다).
      const url = publicPost(r?.url);
      const day = r?.day;
      if (!url || !calendarDay(day)) continue;
      const prev = firstDay.get(url);
      if (!prev || day < prev) firstDay.set(url, day);
    }
  }
  const blogs: Record<string, string[]> = Object.create(null);
  for (const [url, day] of firstDay) {
    const blog = blogOfUrl(url)!;
    blogs[blog] = [...(blogs[blog] || []), day];
  }
  return Object.fromEntries(Object.entries(blogs).map(([blog, days]) => [blog, [...days].sort()]));
}

export function topBlogsPayload(dailies: readonly (DailyLike | null | undefined)[], now: Date): HomefeedTopBlogsPayload {
  const blogs = topBlogsFromDailies(dailies);
  const days = Object.values(blogs).flat().sort();
  return {
    generatedAt: now.toISOString(),
    source: 'creator-advisor homefeed top',
    window: { from: days[0] || null, to: days.at(-1) || null },
    blogCount: Object.keys(blogs).length,
    postCount: days.length,
    blogs,
    publicRankKeys: publicRankKeys(dailies, now),
  };
}
