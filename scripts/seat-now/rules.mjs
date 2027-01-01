/**
 * "Can a post written today get in?" for the keyword boards. No network here.
 *
 * The first page alone cannot tell two opposite cases apart when it holds no post of this week: people wrote and did not
 * get in (shut), or nobody wrote at all (quiet). On the golden board nearly every such page was the second case, so
 * the posts written this week are counted before anything is called shut.
 */
import { judgePage, WEEK } from '../affiliate-now/rules.mjs';
import { plain } from '../affiliate-now/page.mjs';

const HOUR = 3_600_000;
/** Measured again after this many hours. */
export const DUE_AFTER = 20;
/** A seat nobody lists any more is kept this long, so a word that comes back is not measured twice in one day. */
const KEEP_HOURS = 48;

const words = (text) => plain(text).toLowerCase();

/** Posts of the last week whose title carries every word of the search: people who aimed at it. */
export function aimedThisWeek(items, keyword, now) {
  const first = new Date(now + 9 * HOUR - WEEK * 24 * HOUR).toISOString().slice(0, 10).replace(/-/g, '');
  const wanted = words(keyword).split(' ');
  return items.filter(({ title, postdate }) => {
    const text = words(title).replace(/\s+/g, '');
    return String(postdate) >= first && wanted.every((word) => text.includes(word));
  }).length;
}

/**
 * open: 3+ posts of this week on the first page. narrow: 1-2. quiet: none, and nobody aimed at it this week.
 * shut: people wrote and did not get in. `aimed` null = could not be counted: the answer stays unknown.
 */
export function judgeSeat(page, visitors, aimed) {
  const { seat, week, small, seats } = judgePage(page, visitors);
  const ages = seats.filter(({ kind, age }) => kind === 'blog' && age !== null).map(({ age }) => age);
  if (seat === 'shut' && !Number.isFinite(aimed)) return null;
  return {
    seat: seat !== 'shut' ? seat : aimed > 0 ? 'shut' : 'quiet',
    // Mobile integrated results, including older blog posts and posts without a date.
    blogCount: seats.filter(({ kind }) => kind === 'blog').length,
    week,
    wrote: seat === 'shut' ? aimed : null,
    newest: ages.length ? Math.min(...ages) : null,
    small: small ? { age: small.age, visitors: small.visitors } : null,
  };
}

const listOf = (value) => (Array.isArray(value) ? value : []);

/** "오늘 쓸 말" (today-best): chosen for today, so their first page is opened before anything else. */
export const todaysWords = (best) => listOf(best?.topics).flatMap((topic) => [...listOf(topic.rows), ...listOf(topic.still)]).map((row) => row.keyword).filter(Boolean);

/** Every search the boards show: today's words, then the golden board. Recommended words: only the small and middle ones, the big ones are not for a new post. */
export function listedKeywords(golden, picks, best = null) {
  const picked = listOf(picks?.topics).flatMap((topic) => listOf(topic.rows)).filter(({ tier }) => tier === 'niche' || tier === 'mid');
  return [...new Set([...todaysWords(best), ...[...listOf(golden?.rows), ...picked].map((row) => row.keyword).filter(Boolean)])];
}

/** `first` words lead. Then never measured (in board order), then the oldest; anything measured within DUE_AFTER hours waits. */
export function pickDue(listed, seats, now, limit, first = []) {
  const leads = new Set(first);
  const measured = (keyword) => Date.parse(seats[keyword]?.at ?? '') || 0;
  return listed.filter((keyword) => now - measured(keyword) >= DUE_AFTER * HOUR)
    .map((keyword, order) => ({ keyword, order, at: measured(keyword) }))
    .sort((a, b) => Number(leads.has(b.keyword)) - Number(leads.has(a.keyword)) || a.at - b.at || a.order - b.order)
    .slice(0, limit)
    .map(({ keyword }) => keyword);
}

export function dropUnlisted(seats, listed, now) {
  const kept = new Set(listed);
  return Object.fromEntries(Object.entries(seats).filter(([keyword, { at }]) => kept.has(keyword) || now - Date.parse(at) < KEEP_HOURS * HOUR));
}
