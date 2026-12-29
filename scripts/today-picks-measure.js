'use strict';
/**
 * 오늘의 추천키워드 — 문서수 한 건을 어디서 가져올지 정한다: 24시간 안 실측 → (2027-01-25 부터) 장부 → 네이버.
 *
 * 2027-01-25 부터 네이버는 문서수를 200 에서 멈추고 하루 5,000 번만 답한다. 그래서
 *  · 200 이상인 말은 그 전에 재 둔 장부(data/doc-ledger.json)의 수를 잰 날짜와 함께 쓰고, 네이버를 부르지 않는다.
 *  · 장부에 없는데 네이버가 '200 이상'이라고 답한 말은 수를 모르는 말이다. 판에 싣지 않고 14일 동안 다시 묻지 않는다.
 *  · 회차마다 네이버를 부르는 횟수에 상한을 둔다(다른 판들과 5,000 번을 나눠 쓴다).
 */
const { cachedMeasurement } = require('./today-picks-rounds');
const { ledgerCount, readLedger } = require('./lib/doc-ledger.cjs');
const { searchLimitsApply } = require('./lib/naver-search-limits.cjs');

const LIVE_CALLS_AFTER_LIMITS = 250;
const CAPPED_DAYS = 14;

const isCappedEntry = (entry, now = Date.now()) =>
  entry?.capped === true && now - Date.parse(entry.measuredAt) < CAPPED_DAYS * 86_400_000;
/** 회차를 넘어 남길 기억인가 — 쓸 수 있는 실측이거나 '200 이상'이라는 답. */
const worthKeeping = (entry, now = Date.now()) => Boolean(cachedMeasurement(entry, now)) || isCappedEntry(entry, now);

/**
 * ask(keyword, forceLive) → 문서수 또는 null · isCapped(keyword) → 네이버가 '200 이상'이라고 답했는가.
 * memory 는 부르는 쪽이 저장하는 기억이라 그 자리에서 고친다.
 */
function createDocMeasurer({ ask, isCapped = () => false, memory, keyOf, cacheOnly = false, liveCalls = LIVE_CALLS_AFTER_LIMITS, ledger = readLedger(), clock = Date.now }) {
  const stats = { calls: 0, successes: 0, reused: 0, fromLedger: 0, capped: 0, overLimit: 0 };
  const unknown = { documentCount: null, measuredAt: undefined, cached: true };

  async function measure(candidate, forceLive = false) {
    const now = clock();
    const key = keyOf(candidate.keyword);
    const cached = !forceLive && (cachedMeasurement(memory[key], now) || cachedMeasurement({ count: candidate.documentCount, measuredAt: candidate.measuredAt }, now));
    if (cached) { stats.reused += 1; return { documentCount: cached.count, measuredAt: cached.measuredAt, cached: true }; }
    const onFile = ledgerCount(ledger, candidate.keyword, now);
    if (onFile) { stats.fromLedger += 1; return { documentCount: onFile.docs, measuredAt: onFile.at, cached: true }; }
    // Recovery must never turn a quota failure into fabricated or expired measurements.
    if (cacheOnly) return unknown;
    if (isCappedEntry(memory[key], now)) { stats.capped += 1; return unknown; }
    if (searchLimitsApply(now) && stats.calls >= liveCalls) { stats.overLimit += 1; return unknown; }

    stats.calls += 1;
    const documentCount = await ask(candidate.keyword, forceLive);
    const measuredAt = new Date(clock()).toISOString();
    if (Number.isFinite(documentCount) && documentCount >= 0) {
      stats.successes += 1;
      memory[key] = { count: documentCount, measuredAt };
      return { documentCount, measuredAt, cached: false, live: true };
    }
    if (isCapped(candidate.keyword)) {
      stats.successes += 1;
      stats.capped += 1;
      memory[key] = { count: null, capped: true, measuredAt };
    }
    return { documentCount: null, measuredAt: undefined, cached: false };
  }
  return { measure, stats };
}

module.exports = { LIVE_CALLS_AFTER_LIMITS, CAPPED_DAYS, worthKeeping, createDocMeasurer };
