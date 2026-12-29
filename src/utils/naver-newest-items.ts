/**
 * The newest items of a blog or news search, for callers that used to ask `display=100&sort=date`.
 *
 * From 2027-01-25 there is no newest-first order and one call brings 20 items, so up to three pages are fetched and sorted by their own
 * dates. Three, because pages four and five brought no further article of the last 24 hours for any of five searches (2026-12-29).
 * It finds fewer recent items than sort=date did, so it is not used before the date.
 */
import { SEARCH_MAX_DISPLAY, newestFirst, searchLimitsApply } from './naver-search-limits';

const MAX_PAGES = 3;
/** The most items one search can bring once the limits apply. */
export const NEWEST_ITEMS_MAX = MAX_PAGES * SEARCH_MAX_DISPLAY;

export interface NewestItems {
  ok: boolean;
  status: number;
  /** NAVER's own total; from the date on, 200 means "200 or more". */
  total: number | null;
  items: any[];
}

/** One address per call. Before the date that is the address as it came. */
export function newestItemUrls(url: string, now: number = Date.now()): string[] {
  if (!searchLimitsApply(now)) return [url];
  const wanted = Number(/[?&]display=(\d+)/.exec(url)?.[1]) || SEARCH_MAX_DISPLAY;
  const pages = Math.min(MAX_PAGES, Math.ceil(wanted / SEARCH_MAX_DISPLAY));
  const bare = url.replace(/([?&])(?:display|start|sort)=[^&]*/g, '$1').replace(/&{2,}/g, '&').replace(/\?&/, '?').replace(/[?&]$/, '');
  return Array.from({ length: pages }, (_, page) =>
    `${bare}${bare.includes('?') ? '&' : '?'}display=${SEARCH_MAX_DISPLAY}&start=${page * SEARCH_MAX_DISPLAY + 1}&sort=sim`);
}

/** A failed first page is a failed search; a failed later page only makes the list shorter. */
export async function fetchNewestItems(url: string, call: (url: string) => Promise<Response>, now: number = Date.now()): Promise<NewestItems> {
  const wanted = Number(/[?&]display=(\d+)/.exec(url)?.[1]) || SEARCH_MAX_DISPLAY;
  const seen = new Set<string>();
  const items: any[] = [];
  let total: number | null = null;
  for (const [page, address] of newestItemUrls(url, now).entries()) {
    const response = await call(address);
    if (!response.ok) {
      if (page === 0) return { ok: false, status: response.status, total: null, items: [] };
      break;
    }
    const body = await response.json().catch(() => null) as { total?: unknown; items?: unknown } | null;
    const found: any[] = Array.isArray(body?.items) ? body!.items as any[] : [];
    if (page === 0 && typeof body?.total === 'number' && Number.isFinite(body.total)) total = body.total;
    for (const item of found) {
      const key = String(item?.link || item?.originallink || item?.title || '');
      if (key && seen.has(key)) continue;
      seen.add(key);
      items.push(item);
    }
    if (found.length < SEARCH_MAX_DISPLAY) break;
  }
  return { ok: true, status: 200, total, items: searchLimitsApply(now) ? newestFirst(items).slice(0, wanted) : items };
}
