/**
 * What NAVER allows per search call from 2027-01-25 16:00 KST, for API HUB keys and developer-center keys alike
 * (ncloud.com/support/notice/all/2366): at most 20 items, `start` up to 181, no newest-first order, `total` stops at 200,
 * 5,000 calls a day, and no spreading of calls over several client IDs. Asking for more than allowed is answered with an error.
 *
 * Local search keeps its own limits. DataLab, Search Ads and autocomplete are not part of the change.
 * scripts/lib/naver-search-limits.cjs says the same for the plain scripts; a test keeps the two equal.
 */

/** In force at 16:00. The smaller request is valid before that too, so the whole day uses it. */
export const SEARCH_LIMITS_FROM = Date.parse('2027-01-25T00:00:00+09:00');
export const SEARCH_MAX_DISPLAY = 20;
export const SEARCH_MAX_START = 181;
export const SEARCH_TOTAL_CAP = 200;

/** LEWORD_SEARCH_LIMITS_FROM moves the date: earlier to rehearse the new rules, later if NAVER postpones them. */
function limitsFrom(): number {
  const moved = Date.parse(process.env['LEWORD_SEARCH_LIMITS_FROM'] || '');
  return Number.isFinite(moved) ? moved : SEARCH_LIMITS_FROM;
}

export const searchLimitsApply = (now: number = Date.now()): boolean => now >= limitsFrom();

const SEARCH_URL = /^https:\/\/(?:openapi\.naver\.com\/v1\/search|[^/]+\/search\/v1)\/(\w+)(?:\.json)?(?:\?|$)/;

export const isSearchUrl = (url: string): boolean => SEARCH_URL.test(url);

const capParam = (url: string, name: string, max: number): string =>
  url.replace(new RegExp(`([?&]${name}=)(\\d+)`), (whole, head, value) => (Number(value) > max ? `${head}${max}` : whole));

/** The same request inside the limits. Text around the three parameters is left exactly as it came. */
export function withinSearchLimits(url: string, now: number = Date.now()): string {
  const type = SEARCH_URL.exec(url)?.[1];
  if (!type || type === 'local' || !searchLimitsApply(now)) return url;
  return capParam(capParam(url, 'display', SEARCH_MAX_DISPLAY), 'start', SEARCH_MAX_START)
    .replace(/([?&]sort=)date\b/, '$1sim');
}

let searchCallsMade = 0;
/**
 * From 2027-01-25 one key answers 5,000 searches a day and every scheduled job shares it. A job states its own share in
 * LEWORD_SEARCH_CALL_CEILING; past it the job is told "daily limit" without asking NAVER. Not set (the app on a PC) = no ceiling.
 */
export function searchCallAllowed(url: string, now: number = Date.now()): boolean {
  const ceiling = Number(process.env['LEWORD_SEARCH_CALL_CEILING']) || 0;
  if (!ceiling || !searchLimitsApply(now) || !SEARCH_URL.test(url)) return true;
  searchCallsMade += 1;
  if (searchCallsMade === ceiling + 1) console.warn(`[네이버 검색] 이 작업의 몫 ${ceiling}번을 다 써서 더 부르지 않습니다.`);
  return searchCallsMade <= ceiling;
}
export function resetSearchCallCeiling(): void { searchCallsMade = 0; }

/** True when `total` only says "200 or more": reading it as a small number of posts makes every big word look golden. */
export const isTotalCapped = (total: unknown, now: number = Date.now()): boolean =>
  searchLimitsApply(now) && Number(total) >= SEARCH_TOTAL_CAP;

/** Blog items carry `postdate` (20261228), news items `pubDate` (RFC 822). 0 = no date on the item. */
export function searchItemTime(item: unknown): number {
  const { postdate, pubDate } = (item ?? {}) as { postdate?: unknown; pubDate?: unknown };
  const day = /^(\d{4})(\d{2})(\d{2})$/.exec(String(postdate ?? ''));
  const time = Date.parse(day ? `${day[1]}-${day[2]}-${day[3]}T00:00:00+09:00` : String(pubDate ?? ''));
  return Number.isFinite(time) ? time : 0;
}

/** Newest first, the stand-in for sort=date. */
export const newestFirst = <T>(items: readonly T[]): T[] => [...items].sort((a, b) => searchItemTime(b) - searchItemTime(a));
