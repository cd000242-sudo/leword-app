/**
 * Daily interest over 400 days -> "is today a good day to write this". No network here.
 * Whole weeks only tell what happened up to last Sunday: on January 2 every Christmas word still looked like it was rising.
 */
const DAY = 86_400_000;
export const koreaDate = (now, daysAgo = 0) => new Date(now + 9 * 3_600_000 - daysAgo * DAY).toISOString().slice(0, 10);
const average = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);
const percent = (after, before) => (before > 0 ? Math.round((after / before - 1) * 100) : null);

const RISE = 20;
const SEASON = 30;
/** Last year the next two weeks fell this much: the day it was for is over (해돋이 on January 2, 연금저축 after the year-end deadline). */
const ENDING = -30;
/** Fewer searched days than this in the last 28 and the daily numbers are noise. */
const SEEN_DAYS = 12;
/** A word that hardly existed and was then looked up on this many of the last 7 days is new, not unknown. */
const NEW_DAYS = 4;
const NEW_GROWTH = 150;
export const LIVE = ['new', 'rising', 'season'];

/** Yesterday arrives some hours after midnight. Until then every word would seem to have dropped: count back from the newest day anyone has. */
export function daysLate(series, now) {
  const newest = series.flatMap((points) => points.slice(-1).map(({ period }) => period)).sort().at(-1);
  const late = newest ? Math.round((Date.parse(koreaDate(now, 1)) - Date.parse(newest)) / DAY) : 0;
  return Math.min(3, Math.max(0, late));
}

/** points: [{ period, ratio }] by day; a day nobody searched is missing and counts as zero. */
export function readDaily(points, now) {
  const byDay = new Map((points ?? []).map(({ period, ratio }) => [period, Number(ratio)]));
  const days = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => byDay.get(koreaDate(now, to - i)) ?? 0);
  const last7 = average(days(1, 7));
  const before = average(days(8, 35));
  const seen = days(1, 28).filter((value) => value > 0).length;
  const weeks = Array.from({ length: 26 }, (_, i) => Math.round(average(days((25 - i) * 7 + 1, (25 - i) * 7 + 7)) * 10) / 10);
  const base = { change: percent(last7, before), next: null, weeks };
  const justNow = days(1, 7).filter((value) => value > 0).length >= NEW_DAYS && (before === 0 || base.change >= NEW_GROWTH);
  if (seen < SEEN_DAYS || !last7) return { ...base, verdict: justNow ? 'new' : 'unknown' };

  // 364 days ago is the same weekday. The same week and the two after it, a year ago. Three weeks of any kind smooth a holiday.
  const yearAgo = average(days(365, 371));
  const yearNext = average(days(351, 364));
  const next = byDay.has(koreaDate(now, 371)) || yearAgo > 0 ? percent(yearNext, yearAgo) : null;
  const top = Math.max(...[0, 1, 2, 3, 4].map((week) => average(days(week * 7 + 1, week * 7 + 7))));
  const last3 = average(days(1, 3));
  const falling = last7 < top * 0.6 || last3 < last7 * 0.6;
  const season = next !== null && next >= SEASON;
  const verdict = season && last7 >= before * 0.6 ? 'season'
    : falling || (next !== null && next <= ENDING) ? 'past'
      : base.change !== null && base.change >= RISE ? 'rising' : 'steady';
  return { ...base, next, verdict };
}

/** +240% is easier to read as 3.4 times. */
const times = (percent) => (percent >= 100 ? `${(1 + percent / 100).toFixed(1).replace(/\.0$/, '')}배` : null);

/** One line with measured numbers only. */
export function whyToday({ verdict, change, next }, monthly) {
  const grew = monthly?.change >= RISE ? `한 달 검색도 ${monthly.days}일 전보다 ${monthly.change}% 많습니다` : '';
  if (verdict === 'season') return [`작년에는 이 무렵부터 2주 동안 검색이 ${times(next) ? `${times(next)}로` : `${next}%`} 늘었습니다`, change >= RISE ? '올해도 이미 오르고 있습니다' : ''].filter(Boolean).join(' · ');
  if (verdict === 'new') return '거의 없던 검색이 최근 7일 사이에 생겼습니다';
  if (verdict === 'rising') return [times(change) ? `최근 7일 검색이 그 전 4주의 ${times(change)}입니다` : `최근 7일 검색이 그 전 4주보다 ${change}% 많습니다`, grew].filter(Boolean).join(' · ');
  return grew;
}
