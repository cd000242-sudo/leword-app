/** Everything today-best asks over the network. Keys come from the environment and are never printed. */
import { ask, wait } from '../affiliate-now/sources.mjs';
import { koreaDate } from './trend.mjs';

const GROUP = 5;
const DAYS = 400;

/** The hub first, then the older open API: the same answer from either. A road that refuses twice in a row is left. */
function trendRoads(keys) {
  return [
    keys.hubId && { url: `${keys.hubBase}/search-trend/v1/search`, headers: { 'X-NCP-APIGW-API-KEY-ID': keys.hubId, 'X-NCP-APIGW-API-KEY': keys.hubKey }, refused: 0 },
    keys.openId && { url: 'https://openapi.naver.com/v1/datalab/search', headers: { 'X-Naver-Client-Id': keys.openId, 'X-Naver-Client-Secret': keys.openSecret }, refused: 0 },
  ].filter(Boolean);
}

/** word -> daily points. A word with no record gets []; a word whose question failed is missing, so it is asked again next time. */
export async function dailyInterest(keys, words, now, { until = Infinity, askOne = ask, pause = 120, workers = 2, onAnswer } = {}) {
  const roads = trendRoads(keys);
  const groups = Array.from({ length: Math.ceil(words.length / GROUP) }, (_, i) => words.slice(i * GROUP, i * GROUP + GROUP));
  const found = new Map();
  let calls = 0;
  const question = async (group) => {
    const body = JSON.stringify({ startDate: koreaDate(now, DAYS), endDate: koreaDate(now, 1), timeUnit: 'date', keywordGroups: group.map((word) => ({ groupName: word, keywords: [word] })) });
    for (const road of roads) {
      if (road.refused >= 3) continue;
      calls += 1;
      const answer = await askOne(road.url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...road.headers }, body }, 12_000, 'json');
      if (Array.isArray(answer?.results)) { road.refused = 0; return answer.results; }
      road.refused += 1;
    }
    return null;
  };
  await Promise.all(Array.from({ length: workers }, async () => {
    while (groups.length && Date.now() < until && roads.some((road) => road.refused < 3)) {
      const group = groups.shift();
      const results = await question(group);
      if (results) {
        const byTitle = new Map(results.map(({ title, data }) => [title, data ?? []]));
        for (const word of group) { found.set(word, byTitle.get(word) ?? []); onAnswer?.(word, byTitle.get(word) ?? []); }
      }
      await wait(pause);
    }
  }));
  return { found, calls };
}

/** A measured word of middle size: small words still get enough digits next to it. */
export function anchorOf(volumes) {
  const known = Object.entries(volumes).filter(([, { value, about }]) => !about && value >= 20_000 && value <= 150_000).sort(([, a], [, b]) => a.value - b.value);
  return known.length ? { word: known[Math.floor(known.length / 2)][0], volume: known[Math.floor(known.length / 2)][1].value } : null;
}

/**
 * The search ad tool answers "< 10" for many policy words people look up every day (근로장려금 신청, 자동차세 연납). Their size comes from
 * the trend of the same 30 days next to a word whose size is known: within 4% for 13 of 15 words measured both ways on 2027-01-02.
 */
export async function hiddenVolumes(keys, words, anchor, now, { until = Infinity, askOne = ask, pause = 120, workers = 3 } = {}) {
  const roads = trendRoads(keys); const found = new Map();
  const groups = Array.from({ length: Math.ceil(words.length / (GROUP - 1)) }, (_, i) => words.slice(i * (GROUP - 1), (i + 1) * (GROUP - 1)));
  const question = async (group) => {
    const body = JSON.stringify({ startDate: koreaDate(now, 31), endDate: koreaDate(now, 2), timeUnit: 'date', keywordGroups: [anchor.word, ...group].map((word) => ({ groupName: word, keywords: [word] })) });
    for (const road of roads) {
      if (road.refused >= 3) continue;
      const answer = await askOne(road.url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...road.headers }, body }, 12_000, 'json');
      if (Array.isArray(answer?.results)) { road.refused = 0; return answer.results; }
      road.refused += 1;
    }
    return null;
  };
  await Promise.all(Array.from({ length: workers }, async () => {
    while (groups.length && Date.now() < until && roads.some((road) => road.refused < 3)) {
      const group = groups.shift();
      const sums = new Map((await question(group) ?? []).map(({ title, data }) => [title, (data ?? []).reduce((sum, { ratio }) => sum + ratio, 0)]));
      if (sums.get(anchor.word) > 0) for (const word of group) found.set(word, Math.round(anchor.volume * (sums.get(word) ?? 0) / sums.get(anchor.word)));
      await wait(pause);
    }
  }));
  return found;
}

/** What the search box offers after this word. null = no answer. */
export async function completions(word, askOne = ask) {
  const url = `https://ac.search.naver.com/nx/ac?q=${encodeURIComponent(word)}&con=1&frm=nv&ans=2&r_format=json&r_enc=UTF-8&r_unicode=0&t_koreng=1&run=2&rev=4&q_enc=UTF-8&st=100`;
  const answer = await askOne(url, {}, 6000, 'json');
  if (!Array.isArray(answer?.items)) return null;
  return [...new Set((answer.items[0] ?? []).map((item) => String(Array.isArray(item) ? item[0] : item).trim()).filter((text) => text && text !== word))];
}
