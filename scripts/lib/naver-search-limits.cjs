/** The plain-script twin of src/utils/naver-search-limits.ts (kept equal by naver-search-limits.test.ts). */
'use strict';

const SEARCH_LIMITS_FROM = Date.parse('2027-01-25T00:00:00+09:00');
const SEARCH_MAX_DISPLAY = 20;
const SEARCH_MAX_START = 181;
const SEARCH_TOTAL_CAP = 200;

/** LEWORD_SEARCH_LIMITS_FROM moves the date: earlier to rehearse the new rules, later if NAVER postpones them. */
function limitsFrom() {
  const moved = Date.parse(process.env.LEWORD_SEARCH_LIMITS_FROM || '');
  return Number.isFinite(moved) ? moved : SEARCH_LIMITS_FROM;
}
const searchLimitsApply = (now = Date.now()) => now >= limitsFrom();

const SEARCH_URL = /^https:\/\/(?:openapi\.naver\.com\/v1\/search|[^/]+\/search\/v1)\/(\w+)(?:\.json)?(?:\?|$)/;
const capParam = (url, name, max) =>
  url.replace(new RegExp(`([?&]${name}=)(\\d+)`), (whole, head, value) => (Number(value) > max ? `${head}${max}` : whole));

function withinSearchLimits(url, now = Date.now()) {
  const type = SEARCH_URL.exec(url)?.[1];
  if (!type || type === 'local' || !searchLimitsApply(now)) return url;
  return capParam(capParam(url, 'display', SEARCH_MAX_DISPLAY), 'start', SEARCH_MAX_START)
    .replace(/([?&]sort=)date\b/, '$1sim');
}

const isTotalCapped = (total, now = Date.now()) => searchLimitsApply(now) && Number(total) >= SEARCH_TOTAL_CAP;

function searchItemTime(item) {
  const { postdate, pubDate } = item ?? {};
  const day = /^(\d{4})(\d{2})(\d{2})$/.exec(String(postdate ?? ''));
  const time = Date.parse(day ? `${day[1]}-${day[2]}-${day[3]}T00:00:00+09:00` : String(pubDate ?? ''));
  return Number.isFinite(time) ? time : 0;
}
const newestFirst = (items) => [...items].sort((a, b) => searchItemTime(b) - searchItemTime(a));

/** The twin of newestItemUrls in src/utils/naver-newest-items.ts, where the reasons are written. */
const NEWEST_PAGES = 3;
function newestItemUrls(url, now = Date.now()) {
  if (!searchLimitsApply(now)) return [url];
  const wanted = Number(/[?&]display=(\d+)/.exec(url)?.[1]) || SEARCH_MAX_DISPLAY;
  const pages = Math.min(NEWEST_PAGES, Math.ceil(wanted / SEARCH_MAX_DISPLAY));
  const bare = url.replace(/([?&])(?:display|start|sort)=[^&]*/g, '$1').replace(/&{2,}/g, '&').replace(/\?&/, '?').replace(/[?&]$/, '');
  return Array.from({ length: pages }, (_, page) =>
    `${bare}${bare.includes('?') ? '&' : '?'}display=${SEARCH_MAX_DISPLAY}&start=${page * SEARCH_MAX_DISPLAY + 1}&sort=sim`);
}

module.exports = { SEARCH_LIMITS_FROM, SEARCH_MAX_DISPLAY, SEARCH_MAX_START, SEARCH_TOTAL_CAP, searchLimitsApply, withinSearchLimits, isTotalCapped, searchItemTime, newestFirst, newestItemUrls };
