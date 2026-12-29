/** How the open-API rank fallback walks the blog search: one page size, every start, and how deep that reaches. */
import { SEARCH_MAX_DISPLAY, SEARCH_MAX_START, searchLimitsApply } from './naver-search-limits';

/** The first 30 results: one call today, two once a call answers 20 at most. Asking once would call rank 21 to 30 "not found". */
export function firstThirtyPages(now: number = Date.now()): Array<{ display: number; start: number }> {
  return searchLimitsApply(now)
    ? [{ display: SEARCH_MAX_DISPLAY, start: 1 }, { display: SEARCH_MAX_DISPLAY, start: SEARCH_MAX_DISPLAY + 1 }]
    : [{ display: 30, start: 1 }];
}

export function openApiRankPages(now: number = Date.now()): { pageSize: number; depth: number; starts: number[] } {
  const limited = searchLimitsApply(now);
  const pageSize = limited ? SEARCH_MAX_DISPLAY : 100;
  const lastStart = limited ? SEARCH_MAX_START : 401;
  const starts = Array.from({ length: Math.floor((lastStart - 1) / pageSize) + 1 }, (_, page) => page * pageSize + 1);
  return { pageSize, depth: lastStart + pageSize - 1, starts };
}
