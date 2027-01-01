/** Which words are worth asking about today. Everything here is already measured or published: no network. */
import { isMoney, isNever, isPastDate, norm } from './words.mjs';

/** A month of searches that grew this much since the earlier warehouse. */
export const GREW = 20;
const listOf = (value) => (Array.isArray(value) ? value : []);

const usable = (seed) => seed && !seed.svEstimated && !seed.pcSearchVolumeLt10 && !seed.mobileSearchVolumeLt10 && Number.isFinite(seed.searchVolume);

/** Warehouse now against the warehouse of some days ago: { keyword, volume, before, change, source }. */
export function grewSince(nowDb, beforeDb) {
  const before = new Map(listOf(beforeDb?.seeds).filter(usable).map((seed) => [norm(seed.keyword), seed.searchVolume]));
  const days = Math.round((Date.parse(nowDb?.builtAt) - Date.parse(beforeDb?.builtAt)) / 86_400_000);
  if (!(days > 0)) return { days: null, rows: [] };
  const rows = listOf(nowDb?.seeds).filter(usable).flatMap((seed) => {
    const old = before.get(norm(seed.keyword));
    if (!old) return [];
    const change = Math.round((seed.searchVolume / old - 1) * 100);
    return change >= GREW ? [{ keyword: seed.keyword, volume: seed.searchVolume, before: old, change, source: seed.source ?? '' }] : [];
  });
  return { days, rows };
}

/** Words people look up every year in this month or the next, from the season list and the ad tool's month shelves. */
export function seasonWords(nowDb, seasonal, month) {
  const months = [month, month % 12 + 1];
  const volume = new Map(listOf(nowDb?.seeds).filter(usable).map((seed) => [norm(seed.keyword), seed.searchVolume]));
  const shelves = months.map((number) => `month:${number}`);
  const fromShelf = listOf(nowDb?.seeds).filter((seed) => usable(seed) && shelves.includes(seed.source))
    .map((seed) => ({ keyword: seed.keyword, volume: seed.searchVolume, source: seed.source }));
  const fromList = listOf(seasonal?.topics).filter((topic) => months.includes(Number(topic.month)))
    .flatMap((topic) => [topic.keyword, ...listOf(topic.suggestions).slice(0, 4)])
    .filter(Boolean).map((keyword) => ({ keyword, volume: volume.get(norm(keyword)) ?? null, source: 'season' }));
  return [...fromList, ...fromShelf];
}

/** Money words of the warehouse that people look up all year: the trend decides which of them are for today. */
export const moneyWords = (nowDb) => listOf(nowDb?.seeds).filter((seed) => usable(seed) && isMoney(seed.keyword))
  .map((seed) => ({ keyword: seed.keyword, volume: seed.searchVolume, source: 'money' }));

/** What the golden and the recommended board carry, so a good word found there is not lost. */
export function boardWords(golden, picks) {
  const rows = [...listOf(golden?.rows), ...listOf(picks?.topics).flatMap((topic) => listOf(topic.rows)).filter((row) => row.ratio >= 1)];
  return rows.map((row) => ({ keyword: row.keyword, volume: row.searchVolume ?? null, docs: row.documentCount ?? null, source: 'board' }));
}

/** One row a word; the first list that carries it names the source, and measured facts of the later ones are added. */
export function mergeWords(lists, now) {
  const merged = new Map();
  for (const row of lists.flat()) {
    const key = norm(row.keyword);
    if (key.length < 2 || key.length > 18 || isNever(row.keyword) || isPastDate(row.keyword, now)) continue;
    const known = merged.get(key);
    merged.set(key, known ? { ...row, ...Object.fromEntries(Object.entries(known).filter(([, value]) => value !== null && value !== undefined)) } : row);
  }
  return [...merged.values()];
}

/** How many of each kind go to the judge. Growth first: it is today's news; then money, which members ask for most. */
export function shortlist(rows, limits = { grew: 620, season: 220, money: 160, board: 200 }) {
  const size = (row) => Math.log10(Math.max(10, row.volume ?? 10));
  const kindOf = (row) => (Number.isFinite(row.change) ? 'grew' : row.source === 'money' ? 'money' : row.source === 'board' ? 'board' : 'season');
  // A huge one-word search is not for a small blog, and a jump of thousands of percent is mostly a day that has passed.
  const worth = (row) => Math.min(150, row.change ?? 0) / 50 + Math.min(4.4, size(row)) + (norm(row.keyword).length >= 5 ? 1 : 0) + (isMoney(row.keyword) ? 2 : 0);
  return Object.entries(limits).flatMap(([kind, limit]) => rows.filter((row) => kindOf(row) === kind).sort((a, b) => worth(b) - worth(a)).slice(0, limit));
}
