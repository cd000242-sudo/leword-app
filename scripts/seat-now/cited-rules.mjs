/** The blog posts quoted by the AI briefing: which ones still have to be opened, and the day a post page prints. No network here. */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A page without a readable day (deleted, private) is tried again after this many days; a blog may also grow in the meantime. */
const RETRY_DAYS = 4;
const RECHECK_DAYS = 21;

const listOf = (value) => (Array.isArray(value) ? value : []);

/** Every quoted blog post once, by its number. */
export function citedPosts(board) {
  const posts = new Map();
  for (const { url } of listOf(board?.rows).flatMap((row) => listOf(row.sources))) {
    const found = String(url).match(/^https:\/\/(?:m\.)?blog\.naver\.com\/([A-Za-z0-9_-]+)\/(\d+)/);
    if (found && !posts.has(found[2])) posts.set(found[2], { blog: found[1], no: found[2] });
  }
  return [...posts.values()];
}

export function pickUnread(posts, known, now, limit) {
  return posts.filter(({ no }) => {
    const row = known[no];
    return !row || now - Date.parse(row.at) > (row.day ? RECHECK_DAYS : RETRY_DAYS) * DAY;
  }).slice(0, limit);
}

/** "2026. 12. 16. 9:30" or "3시간 전" on the post page -> 2026-12-16 (Korean day). null = not printed. */
export function dayOf(html, now, daysAgo) {
  const printed = String(html).match(/se_publishDate[^>]*>\s*([^<]+)</)?.[1]?.trim() ?? '';
  const age = daysAgo(printed.match(/^\d{4}\.\s*\d{1,2}\.\s*\d{1,2}\./)?.[0] ?? printed, now);
  return age === null ? null : new Date(now + 9 * HOUR - age * DAY).toISOString().slice(0, 10);
}
