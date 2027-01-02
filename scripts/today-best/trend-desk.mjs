/**
 * Asks NAVER's search trend. Two roads give the same answer: the hub, and the older open API whose 1,000 questions a day are shared with the website.
 * On 2027-01-02 the hub answered "호출 오류" to every question for ten seconds while the open API had nothing left. Leaving a road after three refusals
 * ended the whole round there. An error that passes is waited out now; only a closed road (no permission, the day's share used up) is left.
 */
import { wait } from '../affiliate-now/sources.mjs';

/** The website and the other rounds live on the same 1,000, so one round may take only this many. */
const SPARE_CALLS = 100;
const TRIES = 5;
const LONGEST_WAIT = 20_000;

export async function askTrend(url, init, ms = 12_000) {
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
    return { status: response.status, text: await response.text() };
  } catch { return { status: 0, text: '' }; }
}

/** 429 also means "too fast"; only a day's share that is gone closes the road. */
const isClosed = ({ status, text }) => status === 401 || status === 403 || (status === 429 && /quota|한도/i.test(text));
const resultsOf = ({ status, text }) => { try { const { results } = status === 200 ? JSON.parse(text) : {}; return Array.isArray(results) ? results : null; } catch { return null; } };

function roadsOf(keys) {
  return [
    keys.hubId && { name: 'hub', left: Infinity, url: `${keys.hubBase}/search-trend/v1/search`, headers: { 'X-NCP-APIGW-API-KEY-ID': keys.hubId, 'X-NCP-APIGW-API-KEY': keys.hubKey } },
    keys.openId && { name: 'open', left: SPARE_CALLS, url: 'https://openapi.naver.com/v1/datalab/search', headers: { 'X-Naver-Client-Id': keys.openId, 'X-Naver-Client-Secret': keys.openSecret } },
  ].filter(Boolean).map((road) => ({ ...road, closed: false }));
}

/** question(body) -> results, or null when nobody answered. `refusals` counts what was answered instead, for the log. */
export function trendDesk(keys, { until = Infinity, askOne = askTrend, rest = 1_500 } = {}) {
  const roads = roadsOf(keys); const refusals = {}; let calls = 0;
  const isOpen = (road) => !road.closed && road.left > 0 && Date.now() < until;
  const askRoad = async (road, body) => {
    for (let turn = 0; turn < TRIES && isOpen(road); turn += 1) {
      if (turn) await wait(Math.min(LONGEST_WAIT, rest * 2 ** (turn - 1)));
      if (!isOpen(road)) return null;
      road.left -= 1; calls += 1;
      const answer = await askOne(road.url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...road.headers }, body });
      const results = resultsOf(answer);
      if (results) return results;
      const name = `${road.name} ${answer.status}`; refusals[name] = (refusals[name] ?? 0) + 1;
      road.closed = road.closed || isClosed(answer);
    }
    return null;
  };
  return {
    question: async (body) => { for (const road of roads) { const results = await askRoad(road, body); if (results) return results; } return null; },
    isOpen: () => roads.some(isOpen),
    calls: () => calls,
    refusals: () => Object.entries(refusals).map(([name, times]) => `${name} x${times}`).join(', '),
  };
}
