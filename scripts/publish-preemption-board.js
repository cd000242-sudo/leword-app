#!/usr/bin/env node
/**
 * 선점 보드를 사이트로 발행한다.
 *
 * 배치가 낸 보드에는 운영자용 정보(탈락 사유·게이트 임계값·표본 로그)가 섞여 있다.
 * 그대로 올리면 공개 파일에 내부 판단 근거가 통째로 나간다. 여기서 화면에 필요한
 * 것만 골라 옮긴다.
 *
 * 안전장치 — 전부 "조용히 나쁜 것을 올리지 않기" 위한 것이다:
 *   ① 0행이면 기존 파일을 덮지 않는다. 빈 회차가 좋은 보드를 지우면 안 된다.
 *   ② 근거(evidence)가 없는 행은 버린다. 근거 없는 행이 화면에 나가면 이 보드의
 *      값어치가 사라진다.
 *   ③ 합성·샘플 표식(generator 가 sample/ui-check)이면 거부한다. 검증용 가짜
 *      데이터를 실수로 발행하는 사고를 막는다.
 *
 * 사용:
 *   node scripts/publish-preemption-board.js --in=board32.json
 *   ... --dest=<경로>   기본: tmp/leaderspro-admin-work/spa/public/data/preemption-board.json
 *   ... --dryRun        무엇이 올라갈지만 보여준다
 */
'use strict';

require('ts-node/register/transpile-only');

const fs = require('fs');
const path = require('path');
const { classifySearchIntent, resolveIntentFromSerp } = require('../src/utils/keyword-intent');
const { SECTION_MARKER_VERSION, trustedSections } = require('../src/utils/naver-serp-structure');
const { judgeEarlyMover } = require('../src/utils/early-mover');
const { repairFreeSample } = require('../src/utils/free-sample');
const { shapeFromLabel, analyzeDemandWithRecency } = require('../src/utils/keyword-demand-shape');
const { judgeNamedPersonRisk } = require('../src/utils/named-person-risk');
const { judgeCompleteness } = require('../src/utils/keyword-completeness');
const { adviseFromLayout } = require('../src/utils/serp-layout-advice');
const { referenceRowReason } = require('../src/utils/reference-row-reason');
const { judgeTimingGroup } = require('../src/utils/preemption-timing-group');
// 자리 판정 근거를 화면까지 실어 보내려면 여기서도 커버리지를 계산해야 한다.
const { titleCoverage } = require('../src/utils/serp-winnability');
const { mergeCarryRows } = require('../src/utils/board-carry');
const { TIER_ORDER } = require('../src/utils/preemption-gate');
// 줄 세우기 — 피크 검색량순, 상위 포화(정면 8/10↑)는 뒤로. 판정은 board-order 가 단일 출처.
const { orderForPublish } = require('../src/utils/board-order');
// 죽은 행 — 카드로 답이 나오는 검색어·수익 판정 bad. 등급(검색량÷문서수)은 의도를 못 본다.
const { judgeDeadRow } = require('../src/utils/board-dead-rows');
const { repairGoldenBoardTitles } = require('./repair-golden-board-titles');
const { searchLimitsApply } = require('./lib/naver-search-limits.cjs');
const { classifyGoldenShortTrend, retainGoldenShortTrend, shortTrendCandidates, unknownGoldenShortTrend } = require('../src/utils/golden-short-trend');

const DEFAULT_DEST = path.join(
  __dirname, '..', 'tmp', 'leaderspro-admin-work', 'spa', 'public', 'data', 'preemption-board.json',
);

function arg(name, fallback = '') {
  const found = process.argv.find((a) => a.startsWith(`--${name}=`));
  return found ? found.slice(name.length + 3) : fallback;
}
const hasFlag = (name) => process.argv.includes(`--${name}`);

function publicationMetadata(previous, publishedAt, mode = 'full') {
  const publicationMode = mode === 'daily' ? 'daily' : 'full';
  const lastFullPublishedAt = publicationMode === 'full' ? publishedAt
    : previous?.lastFullPublishedAt || (previous?.publicationMode !== 'daily' ? previous?.publishedAt : null) || null;
  return { publishedAt, publicationMode, lastFullPublishedAt };
}

/** Daily trends never refresh the age of the independent SERP measurement. */
async function enrichShortTermTrends(rows, options = {}) {
  const nowMs = options.nowMs ?? Date.now();
  const budget = Math.min(120, options.budget ?? 60);
  const normalized = rows.map(row => ({ ...row, shortTermTrend: retainGoldenShortTrend(row.shortTermTrend, nowMs) }));
  const skipped = new Set(options.skipKeywords || []);
  const candidates = shortTrendCandidates(normalized.filter(row => !skipped.has(trendKey(row))), nowMs, budget);
  if (candidates.length === 0) return normalized;
  const provider = require('../src/utils/trend-type-classifier');
  const fetchHorizon = options.fetchHorizon || provider.fetchDatalabHorizon;
  const fetchSeries = options.fetchSeries || provider.fetchKeywordTimeseries30Day;
  const config = options.config || {};
  let horizon;
  try { horizon = await fetchHorizon(config, nowMs); } catch { return normalized; }
  if (!horizon) return normalized;
  const measuredAt = new Date(nowMs).toISOString();
  const byRow = new Map();
  for (const row of candidates) {
    if (options.onAttempt) options.onAttempt(row.keyword);
    try {
      const raw = await fetchSeries(row.keyword, config);
      const points = raw.dates.map((period, index) => ({ period, ratio: raw.series[index] }));
      byRow.set(row, classifyGoldenShortTrend(points, horizon, measuredAt, nowMs));
    } catch {
      byRow.set(row, unknownGoldenShortTrend(measuredAt, horizon));
    }
  }
  return normalized.map(row => byRow.has(row) ? { ...row, shortTermTrend: byRow.get(row) } : row);
}

const financialRow = row => /비즈니스|경제|금융|재테크|지원금/.test(String(row.topic || ''))
  || /지원금|장려금|소상공인|정책자금|세액공제|부가세|연금|대출|적금/.test(String(row.keyword || ''));
const trendKey = row => String(row.keyword || '').normalize('NFKC').replace(/\s/g, '').toLowerCase();
function eligibleTrendCandidate(row, nowMs) {
  if (!row || !trendKey(row) || !financialRow(row)) return false;
  // From 2027-01-25 a big word has no count any more; the row says so with null.
  const uncounted = row.documentCount === null && searchLimitsApply(nowMs);
  const at = Date.parse(row.measuredAt || '');
  const sampled = row.serp?.sampledTitles ?? row.sampledTitles;
  const facing = row.serp?.exactTitleHits ?? row.facingPosts;
  if (!Number.isFinite(at) || at > nowMs || nowMs - at > 7 * 86400000
    || !Number.isFinite(row.searchVolume) || row.searchVolume <= 0
    || (!uncounted && !(Number.isFinite(row.documentCount) && row.documentCount >= 0))
    || !Number.isFinite(sampled) || sampled < 5
    || !Number.isFinite(facing) || facing < 0 || facing > sampled) return false;
  const serpSections = trustedSections(row.serp || {}) || row.serpSections || [];
  return !judgeNamedPersonRisk(row.keyword).risky && judgeCompleteness(row.keyword, []).complete
    && !judgeDeadRow({ ...row, serpSections }).dead;
}

/** Safe exception to empty-round protection: real rising evidence can update a surviving board. */
function canCarryTrendOnly(rows, rejections, previous, nowMs = Date.now()) {
  return rows.length === 0 && Array.isArray(previous?.rows) && previous.rows.length > 0
    && rejections.some(row => eligibleTrendCandidate(row, nowMs)
      && retainGoldenShortTrend(row.shortTermTrend, nowMs).status === 'rising');
}

/** A normal batch has no daily trend yet. Check it before the empty guard, once per total budget. */
async function prepareTrendOnlyRound(rows, rejections, previous, options = {}) {
  const nowMs = options.nowMs ?? Date.now();
  const requested = options.budget ?? 60;
  const budget = Number.isFinite(requested) ? Math.max(0, Math.min(120, Math.floor(requested))) : 0;
  const alreadyAllowed = canCarryTrendOnly(rows, rejections, previous, nowMs);
  if (rows.length > 0 || !Array.isArray(previous?.rows) || previous.rows.length === 0 || alreadyAllowed) {
    return { rejections, remainingBudget: budget, attemptedKeywords: [], canCarry: alreadyAllowed };
  }
  const attemptedKeywords = [];
  const unique = new Map();
  for (const row of rejections) if (!unique.has(trendKey(row))) unique.set(trendKey(row), row);
  const candidates = [...unique.values()].filter(row => eligibleTrendCandidate(row, nowMs));
  const measured = await enrichShortTermTrends(candidates, {
    ...options, budget, onAttempt: keyword => { attemptedKeywords.push(trendKey({ keyword })); },
  });
  const byKey = new Map(measured.map(row => [trendKey(row), row.shortTermTrend]));
  const enriched = rejections.map(row => byKey.has(trendKey(row))
    ? { ...row, shortTermTrend: byKey.get(trendKey(row)) } : row);
  return { rejections: enriched, remainingBudget: budget - attemptedKeywords.length, attemptedKeywords,
    canCarry: canCarryTrendOnly(rows, enriched, previous, nowMs) };
}

/** Both lanes share a single provider budget; rejection never changes the golden-board gates. */
async function enrichGoldenTrends(rows, rejections = [], previousCandidates = [], options = {}) {
  const nowMs = options.nowMs ?? Date.now();
  const accepted = new Set(rows.map(trendKey));
  const seen = new Set(accepted);
  const rejected = [...rejections, ...previousCandidates].filter(row => {
    const key = trendKey(row);
    if (!key || seen.has(key)) return false;
    seen.add(key); // A newer invalid measurement must not resurrect the old valid row.
    return eligibleTrendCandidate(row, nowMs);
  });
  const combined = [...rows, ...rejected].sort((a, b) => Number(financialRow(b)) - Number(financialRow(a)));
  const enriched = await enrichShortTermTrends(combined, options);
  const byKey = new Map(enriched.map(row => [trendKey(row), row]));
  const trendCandidates = enriched.filter(row => !accepted.has(trendKey(row)) && row.shortTermTrend.status === 'rising')
    .sort((a, b) => b.shortTermTrend.ratio - a.shortTermTrend.ratio || b.searchVolume - a.searchVolume)
    .slice(0, 12).map(row => {
      const sampledTitles = row.serp?.sampledTitles ?? row.sampledTitles;
      const facingPosts = row.serp?.exactTitleHits ?? row.facingPosts;
      const reason = String(row.reason || row.note || referenceRowReason(row)).slice(0, 500);
      return {
        keyword: row.keyword, topic: row.topic, searchVolume: row.searchVolume, documentCount: row.documentCount,
        measuredAt: row.measuredAt, shortTermTrend: row.shortTermTrend, money: row.money || null,
        currentSource: row.currentSource || null, sampledTitles, facingPosts, reason, note: reason,
        sourceUrl: /^https?:\/\//i.test(String(row.currentSource?.sourceUrl || row.currentSource?.url || ''))
          ? String(row.currentSource.sourceUrl || row.currentSource.url) : null,
        serp: { sampledTitles, exactTitleHits: facingPosts, topTitles: (row.serp?.topTitles || []).slice(0, 10) },
        serpSections: trustedSections(row.serp || {}) || row.serpSections || [], monetize: row.monetize || null,
      };
    });
  return { rows: rows.map(row => byKey.get(trendKey(row))), trendCandidates };
}

/**
 * 화면이 쓰는 필드만 남긴다. 운영자용 정보는 여기서 걸러진다.
 *
 * 의도 판정을 여기서 한 번 더 하는 이유: 후보 단계에서는 SERP 를 아직 안 봤기 때문에
 * 명사형 키워드('강아지 사료')가 전부 '분류 안 됨' 으로 남는다. 발행 시점에는 구획
 * 실측이 있으므로 그걸로 채운다. 화면이 보는 값의 단일 출처는 여기다.
 */
function toPublicRow(row) {
  const serp = row.serp || {};

  // 옛 세대 마커로 센 구획은 "못 본 것"으로 본다.
  // v1 은 탭바를 쇼핑으로 셌고, 그걸 믿으면 69행 전부가 '구매 검토'가 된다.
  const sections = trustedSections(serp);
  const trusted = sections !== null;

  /*
   * "뜨는 중인데 아직 아무도 모르는" 판정.
   * 자리가 빈 이유가 '관심이 없어서'인지 '아직 못 채서'인지를 여기서 가른다.
   */
  const earlyMover = judgeEarlyMover({
    // trendShape 를 싣기 전 세대의 배치 결과는 라벨에서 되짚는다.
    shape: row.trendShape || shapeFromLabel(row.trendLabel),
    searchVolume: row.searchVolume ?? null,
    documentCount: row.documentCount ?? null,
    // '밭 비어 있음'은 정면 글 실측으로 잰다(early-mover 2026-08-12 교체와 짝).
    facingPosts: row.serp && typeof row.serp.exactTitleHits === 'number' ? row.serp.exactTitleHits : null,
    sampledTitles: row.serp && typeof row.serp.sampledTitles === 'number' ? row.serp.sampledTitles : null,
    /*
     * 상위 10개에 **실제로 뭐가 있는지**를 같이 싣는다
     * (사장님 지시 2026-08-22 "자리라는 건 상위노출 자리인데, 상위에 정말
     * 자리가 있는지 확인해 줘야 돼").
     *
     * 판정은 이미 하고 있었다 — exactTitleHits 0 이면 "정면으로 다룬 글 0건".
     * 그런데 발행에서 목록이 떨어져 화면은 숫자만 받았다. 숫자만 보면
     * "어딜 봐서 빈자리냐"에 답할 수가 없다. 실물을 함께 보낸다.
     */
    topTitles: row.serp && Array.isArray(row.serp.topTitles)
      ? row.serp.topTitles.slice(0, 10).map((title) => String(title).slice(0, 90))
      : null,
    // null(못 쟀음)을 false 로 눌러 담으면 안 잰 사실이 근거로 되살아난다.
    inRealtimeNow: row.inRealtimeNow ?? null,
    firstSeenAt: row.firstSeenAt || null,
    hasAiBriefing: row.serp && row.serp.hasAiBriefing,
  });

  // 어느 판에서 싸울 것인가 — 구획의 유무가 아니라 **위아래 순서**가 정한다.
  const layout = adviseFromLayout(sections);

  const intent = resolveIntentFromSerp(classifySearchIntent(row.keyword), sections);
  const intentLabel = intent.intent === 'unknown' ? (row.intentLabel || '') : intent.intentLabel;
  return {
    serpSections: sections || [],
    layoutBestFor: layout.bestFor,
    layoutHeadline: layout.headline,
    layoutRanked: layout.ranked,
    layoutAdsOnTop: layout.adsOnTop,
    earlyMover: earlyMover.early,
    earlyMoverReasons: earlyMover.early ? earlyMover.reasons : [],
    sectionsMeasured: trusted,
    intentSource: intent.source,
    keyword: row.keyword,
    topic: row.topic,
    tier: row.tier,
    tierLabel: row.tierLabel,
    openSlot: row.openSlot ?? null,
    searchVolume: row.searchVolume ?? null,
    documentCount: row.documentCount ?? null,
    evidence: Array.isArray(row.evidence) ? row.evidence : [],
    intentLabel,
    briefingRisk: row.briefingRisk || null,
    regulatoryLabel: row.regulatoryLabel || '',
    trendLabel: row.trendLabel || '',
    shortTermTrend: row.shortTermTrend || unknownGoldenShortTrend(),
    currentSource: row.currentSource || null,
    /*
     * 확장·연관 여부 — 화면이 "씨앗 머리말"과 "거기서 늘린 말"을 갈라 보여 줄 근거다.
     * seedKind  coverage(상시) · seasonal(계절) · warehouse(창고) · related(연관어에서 늘림)
     * expansionWords  씨앗보다 몇 어절 늘었나. 0 이면 씨앗 그대로다.
     */
    seedKind: row.seedKind || null,
    expansionWords: Number.isFinite(Number(row.expansionWords)) ? Number(row.expansionWords) : null,
    timing: row.timing || '',
    monthsToPeak: row.monthsToPeak ?? null,
    /*
     * 시기 그룹 — 화면이 "언제 쓸 것"으로 묶는 키. 실측 산술만 쓴다
     * (preemption-timing-group). 못 쟀으면 빈 문자열로 남는다.
     */
    timingGroup: judgeTimingGroup({
      trendShape: row.trendShape || shapeFromLabel(row.trendLabel),
      monthsToPeak: row.monthsToPeak ?? null,
    }),
    /*
     * SEO/홈판 제목 2종 + 근거. 배치가 회차 실측(형제 후보·1페이지 제목·시기)으로
     * 만든 값을 그대로 통과시킨다. 없으면(옛 세대 board.json) null.
     */
    titles: row.titles && row.titles.seo ? {
      seo: { text: row.titles.seo.text, frame: row.titles.seo.frame, basis: row.titles.seo.basis },
      home: { text: row.titles.home.text, frame: row.titles.home.frame, basis: row.titles.home.basis },
    } : null,
    /*
     * 애드센스(티스토리/구글) 적합 배지. null = 재료 부족(미판정) — 화면은
     * 배지를 안 그리면 된다. 네이버 적합 배지는 없다 — 본판 통과 자체가 그 증거다.
     */
    adsenseFit: row.adsenseFit ?? null,
    // 광고 클릭 실측(검색광고 keywordstool). 화면이 "광고 클릭률 x%" 로 그대로 보여 줄 수 있다.
    adClicks: row.adClicks ?? null,
    adCtrPc: row.adCtrPc ?? null,
    adCtrMobile: row.adCtrMobile ?? null,
    adDepth: row.adDepth ?? null,
    // 수익 결론(클릭할까·무슨 광고·머물까). 보강이 붙인 행에만 있다.
    monetize: row.monetize ?? null,
    // "지금 왜 검색되는가" AI 추론 + 지식인 질문 수 실측 (2026-08-19 사장님 지시)
    whySearch: row.whySearch ?? null,
    // 글감 브리프(Primary Intent·작성가치·경험활용·차별화·각도) — 실측 수치+뉴스 카드 안에서만, 검증 통과분 (사장님 2026-09-09)
    brief: row.brief ?? null,
    kinCount: typeof row.kinCount === 'number' ? row.kinCount : null,
    kinTop: Array.isArray(row.kinTop) ? row.kinTop : null,
    // kinMode 마커가 발행본에 남아야 다음 보강이 재조회 여부를 안다.
    kinMode: typeof row.kinMode === 'string' ? row.kinMode : undefined,
    // 실측 키워드 풀(연관 실측 + AI 검증분, 검색량 순 최대 12) — 전부 실존.
    keywordPool: Array.isArray(row.keywordPool) ? row.keywordPool : null,
    // 30일 트렌드(데이터랩 상대값 실측) — 폰에서도 카드 안에서 그려진다.
    trend: row.trend && Array.isArray(row.trend.series) ? row.trend : null,
    adsenseReason: row.adsenseReason || '',
    /* 문제해결 서브(형제 실측 선별). 빈 배열 = 실측 파생 없음(정직) — 화면은 줄을 숨긴다. */
    subKeywords: Array.isArray(row.subKeywords)
      ? row.subKeywords.map((s) => ({ keyword: s.keyword, searchVolume: s.searchVolume ?? null, frame: s.frame || '' }))
      : [],
    /*
     * 이 숫자가 언제쩍 결과인지.
     *
     * 검색량은 지난 한 달의 총합이라, 정점이 1년 전인 키워드와 지금이 정점인
     * 키워드가 화면에서 똑같은 숫자로 보인다. 어느 달까지 반영된 값인지와
     * 정점 대비 지금 수준을 같이 낸다 — 둘 다 실측 시계열의 단순 나눗셈이다.
     */
    measuredAt: row.measuredAt || null,
    searchVolumeMeasuredAt: row.searchVolumeMeasuredAt,
    documentCountMeasuredAt: row.documentCountMeasuredAt,
    demandAsOf: row.demandAsOf || null,
    latestVsPeakPct: row.latestVsPeakPct ?? null,
    monthsSincePeak: row.monthsSincePeak ?? null,
    recencySummary: row.recencySummary || '',
    // 실측 시계열 — 화면이 '그래프보기'에서 그대로 그린다(추정 아님, 데이터랩 실측).
    demandSeries: Array.isArray(row.demandSeries) ? row.demandSeries : [],
    // 화면이 "이게 뭔데" 를 보여줄 재료. 전부 검색결과에서 그대로 옮긴 글자다.
    meaning: serp.meaning ? {
      citedTitles: serp.meaning.citedTitles || [],
      questions: serp.meaning.questions || [],
      productNames: serp.meaning.productNames || [],
      priceMedian: serp.meaning.priceMedian ?? null,
      priceSamples: serp.meaning.priceSamples ?? 0,
    } : null,
    serp: {
      sampledTitles: serp.sampledTitles ?? null,
      exactTitleHits: serp.exactTitleHits ?? null,
      medianDaysAgo: serp.medianDaysAgo ?? null,
      hasAiBriefing: serp.hasAiBriefing,
      aiBriefingSourceCount: serp.aiBriefingSourceCount ?? null,
      adCount: serp.adCount ?? null,
      /*
       * 자리 판정의 **근거**를 함께 싣는다(사장님 반증 2026-08-21).
       *
       * "상위 4번째 자리가 비어 있음"만 적고 근거를 안 실었더니, 그 자리에
       * 무엇이 있었는지 아무도 확인할 수 없었다 — 검색해 본 사장님 눈에는
       * 제목 맨 앞에 검색어가 박힌 글이 그 자리에 있었다. 순위는 몇 시간이면
       * 바뀌므로 우리가 잰 순간의 제목을 남겨야 주장과 현실을 맞대볼 수 있다.
       * 검증할 수 없는 주장은 보드에 실을 자격이 없다.
       */
      slots: (serp.topTitles || []).slice(0, 6).map((title, index) => ({
        rank: index + 1,
        title: String(title).slice(0, 70),
        // 제목이 검색어를 얼마나 담았나(0~1). 0.6 미만이면 그 자리는 빈 것으로 본다.
        coverage: Math.round(titleCoverage(String(title), row.keyword) * 100) / 100,
      })),
    },
  };
}

// async 가 됐다(2026-09-07) — 이월 행 시계열을 데이터랩에서 채우느라 await 가 필요하다.
async function main() {
  const inPath = arg('in');
  if (!inPath) { console.error('--in=<보드 JSON> 이 필요합니다.'); process.exit(2); }
  if (!fs.existsSync(inPath)) { console.error(`입력 파일 없음: ${inPath}`); process.exit(2); }

  const board = JSON.parse(fs.readFileSync(inPath, 'utf8'));
  const dest = arg('dest') || DEFAULT_DEST;
  let prevPayload = null;
  if (!hasFlag('noCarry') && fs.existsSync(dest)) {
    try { prevPayload = JSON.parse(fs.readFileSync(dest, 'utf8')); } catch { /* No carry on invalid JSON. */ }
  }

  // ③ 가짜 데이터 차단
  const generator = String(board.generator || '');
  if (/sample|ui-check|test/i.test(generator)) {
    console.error(`거부 — 검증용 데이터로 보인다 (generator: ${generator}).`);
    process.exit(3);
  }

  const rows = Array.isArray(board.rows) ? board.rows : [];

  // ② 근거 없는 행 제거
  const hasEvidence = rows.filter((row) => Array.isArray(row.evidence) && row.evidence.length > 0);
  const dropped = rows.length - hasEvidence.length;

  /*
   * 같은 키워드가 두 주제로 올라오는 일이 있다 — 실측에서 '정형외과 임형태'가
   * 건강·의학과 스포츠에 동시에 떴다. 씨앗이 겹치면 생기는 일이고, 화면에서는
   * 같은 카드가 두 번 보인다. 먼저 온 것(=확실한 층)만 남긴다.
   */
  /*
   * 마지막 방어선 — 화면 직전에 한 번 더 거른다.
   *
   * 배치를 돌린 뒤에 규칙이 늘어나는 일이 실제로 있었다. 금지 주제 필터를 넣기
   * 전에 뽑은 후보에 '야설록뜻'이 남아 있었고, 실명 판정을 만들기 전 후보에
   * '정형외과 임형태'가 남아 발행까지 갔다. 발행기가 마지막으로 붙잡는다.
   */
  const blocked = [];
  const safe = hasEvidence.filter((row) => {
    const named = judgeNamedPersonRisk(row.keyword);
    if (named.risky) { blocked.push(`${row.keyword} — ${named.reason}`); return false; }
    const complete = judgeCompleteness(row.keyword, []);
    if (!complete.complete) { blocked.push(`${row.keyword} — ${complete.reason}`); return false; }
    return true;
  });

  const seen = new Set();
  const withEvidence = safe.filter((row) => {
    const key = String(row.keyword).replace(/\s+/g, '');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const deduped = safe.length - withEvidence.length;

  console.log('='.repeat(70));
  console.log('선점 보드 발행');
  console.log('='.repeat(70));
  console.log(`  입력        ${inPath}`);
  console.log(`  행          ${rows.length}${dropped > 0 ? ` · 근거 없는 ${dropped}행 제외` : ''}${blocked.length > 0 ? ` · 규칙 위반 ${blocked.length}행 제외` : ''}${deduped > 0 ? ` · 중복 ${deduped}행 제외` : ''} → ${withEvidence.length}`);
  blocked.forEach((line) => console.log(`                ✕ ${line}`));

  const byTopic = new Map();
  withEvidence.forEach((row) => byTopic.set(row.topic, (byTopic.get(row.topic) || 0) + 1));
  const byTier = {};
  withEvidence.forEach((row) => { byTier[row.tier] = (byTier[row.tier] || 0) + 1; });
  console.log(`  주제        ${byTopic.size}종`);
  console.log(`  참고용(2군)  ${Array.isArray(board.rejections) ? board.rejections.length : 0}행 중 실측 사실이 있는 것만 내보냅니다`);
  console.log(`  층          ${Object.entries(byTier).map(([t, n]) => `${t} ${n}`).join(' · ') || '없음'}`);
  const staleSections = withEvidence.filter((r) => r.serp?.sectionMarkerVersion !== SECTION_MARKER_VERSION).length;
  if (staleSections > 0) {
    console.log(`  구획        ${staleSections}행이 옛 마커(v${withEvidence[0]?.serp?.sectionMarkerVersion ?? '?'}) — 구획·의도 판정을 비웁니다`);
  }
  const aiSeen = withEvidence.filter((r) => r.serp?.hasAiBriefing !== undefined).length;
  console.log(`  AI 브리핑    ${withEvidence.filter((r) => r.serp?.hasAiBriefing === true).length}건 있음 / ${aiSeen}건 측정`);
  const early = withEvidence.filter((r) => judgeEarlyMover({
    shape: r.trendShape || shapeFromLabel(r.trendLabel),
    searchVolume: r.searchVolume ?? null,
    documentCount: r.documentCount ?? null,
    facingPosts: r.serp && typeof r.serp.exactTitleHits === 'number' ? r.serp.exactTitleHits : null,
    sampledTitles: r.serp && typeof r.serp.sampledTitles === 'number' ? r.serp.sampledTitles : null,
    inRealtimeNow: r.inRealtimeNow ?? null,
    firstSeenAt: r.firstSeenAt || null,
    hasAiBriefing: r.serp && r.serp.hasAiBriefing,
  }).early).length;
  console.log(`  선점 적기    ${early}행 (뜨는 중 · 밭 비어 있음 · 실시간 전 · 브리핑 없음 · 새로 생긴 말)`);

  // ① 빈 회차가 기존 보드를 지우지 않게
  // The daily pass promises new search + SERP measurements, not a trend-only timestamp refresh.
  if (hasFlag('requireFreshRows') && withEvidence.length === 0) {
    console.error('거부 — 오늘 새로 검증을 통과한 행이 없어 기존 발행본을 유지합니다.');
    process.exit(4);
  }
  const seriesConfig = (() => {
    try { return require('../src/utils/environment-manager').EnvironmentManager.getInstance().getConfig(); }
    catch { return {}; }
  })();
  const openApi = {
    clientId: process.env.NAVER_CLIENT_ID || seriesConfig.naverClientId || '',
    clientSecret: process.env.NAVER_CLIENT_SECRET || seriesConfig.naverClientSecret || '',
  };
  const seriesHubConfigured = require('../src/utils/naver-api-hub').isApiHubConfigured();
  const canMeasureDaily = (openApi.clientId && openApi.clientSecret) || seriesHubConfigured;
  const preparedTrends = await prepareTrendOnlyRound(withEvidence,
    Array.isArray(board.rejections) ? board.rejections : [], prevPayload, {
      config: openApi, budget: canMeasureDaily ? Number(arg('shortTrendBudget', '60')) : 0,
    });
  const rejections = preparedTrends.rejections;
  const trendOnly = preparedTrends.canCarry;
  if (withEvidence.length === 0 && !trendOnly) {
    const existing = fs.existsSync(dest);
    console.error(`\n거부 — 발행할 행이 없다. ${existing ? '기존 보드를 그대로 둔다.' : '발행할 것이 없다.'}`);
    process.exit(4);
  }

  /*
   * 2군 — **네이버 자리는 늦었지만 외부 유입으로는 쓸 수 있는 밭.**
   *
   * 사장님 지적(2026-08-11): "외부 유입 글로 쓸 수도 있는데…?"
   * 맞다. 여기 떨어진 것은 대부분 '이미 누가 정면으로 썼다' 이지 '수요가 없다' 가
   * 아니다. 실측 예: '시나공 cbt' 는 **월 검색량 7,610** 인데 정면 4건이라 1군에서
   * 빠졌다. 네이버 블로그로는 늦었어도 구글·워드프레스로는 충분한 자리다.
   *
   * 1군과 **한 칸에 섞지 않는다** — 섞으면 "이것도 황금, 저것도 황금"이 되어
   * 보드의 값어치가 사라진다. 별도 배열이고, 화면도 따로 낸다.
   *
   * 외부 유입 판단에 필요한 실측을 함께 싣는다 — 문서수·광고수·정면 건수·어느 판인가.
   * 예전에는 검색량과 이유 문장만 나가서, 화면이 "쓸 만한지" 를 판단할 재료가 없었다.
   *
   * 실명·조각·금지 주제는 여기에도 안 넣는다. 법적 위험이거나 글 제목이 못 되는
   * 것은 참고 가치도 없다.
   */
  let reference = rejections
    .filter((row) => row && row.keyword)
    .filter((row) => !judgeNamedPersonRisk(row.keyword).risky)
    .filter((row) => judgeCompleteness(row.keyword, []).complete)
    .map((row) => ({
      keyword: row.keyword,
      topic: row.topic || '주제 선택 안 함',
      searchVolume: row.searchVolume ?? null,
      documentCount: row.documentCount ?? null,
      /*
       * 광고가 붙어 있으면 외부 유입으로도 값이 나가는 자리다 — 광고주가 이미
       * 돈을 넣고 있다는 뜻이니까. 못 쟀으면 null 이다(0 으로 눌러 담지 않는다).
       */
      adCount: row.serp && typeof row.serp.adCount === 'number' ? row.serp.adCount : null,
      facingPosts: row.serp && typeof row.serp.exactTitleHits === 'number' ? row.serp.exactTitleHits : null,
      sampledTitles: row.serp && typeof row.serp.sampledTitles === 'number' ? row.serp.sampledTitles : null,
      // 이유는 실측 사실만. 임계값은 여기서 걸러진다(reference-row-reason 이 단일 출처).
      note: referenceRowReason(row),
      intentLabel: row.intentLabel || '',
      trendLabel: row.trendLabel || '',
      recencySummary: row.recencySummary || '',
      demandAsOf: row.demandAsOf || null,
      measuredAt: row.measuredAt || null,
    }))
    .filter((row) => row.note);

  /*
   * 누적(이월) 병합 — 회차가 돌 때마다 보드가 쌓인다 (목표 2,000키워드+).
   * 직전 발행본(dest)의 행 중 신규에 없는 것을 carryDays 안에서 이월하고,
   * 같은 키워드는 신규가 이기되 기존 AI 보강 자산을 접붙인다(재보강 콜 절약).
   * --noCarry 로 끄면 예전처럼 대체 발행한다.
   */
  const carryDays = Number(arg('carryDays')) || 90;
  if (trendOnly && Array.isArray(prevPayload?.reference)) {
    const newKeys = new Set(reference.map(trendKey));
    reference = [...reference, ...prevPayload.reference.filter(row => !newKeys.has(trendKey(row)))];
  }
  /*
   * **자리가 없는 행은 싣지 않는다**(사장님 지시 2026-08-28).
   *
   * 8/28 회차 실측: 248행 중 80행(32%)이 openSlot 0 이었다. 상위가 이미 꽉 찬
   * 검색어라 사장님이 그 줄을 하나하나 열어 보고 버리게 된다 — 보드를 보는
   * 이유가 "다시 확인 안 해도 되는 것"인데 그 반대가 된다.
   *
   * openSlot 은 Bright Data 로 받은 **실제 검색 페이지**에서 센 값이다(오픈 API
   * 순위가 아니다). null 은 '못 쟀다'라 버리지 않는다 — 모르는 것과 없는 것은 다르다.
   */
  const merged = mergeCarryRows(withEvidence.map(toPublicRow), prevPayload, {
    carryDays,
    nowMs: Date.now(),
  });
  /*
   * **합친 뒤에 거른다**(사장님 지시 2026-08-28).
   *
   * 처음엔 신규 행에만 걸었는데, 그 회차 신규는 52행이고 이월이 246행이었다 —
   * 83%가 게이트를 우회했다. 화면에 남는 것 기준으로 걸러야 뜻이 있다.
   *
   * ① 자리 없는 행: 열어 보면 이미 상위가 꽉 차 있다. 사장님이 그 줄을
   *    하나하나 확인하고 버리게 되므로 보드를 보는 이유가 사라진다.
   *    null(못 쟀다)은 남긴다 — 모르는 것과 없는 것은 다르다.
   * ② 폐지된 레인: 자리가 있어도 사장님이 못 쓰는 글이면 화면만 채운다
   *    ("대구 cgv 아이맥스" — 안 가봤으면 못 쓴다). 이월로 두면 한 달을 더 간다.
   *    분류가 안 된 행('주제 선택 안 함')도 같이 나간다 — 표본이 OTT·주가·펜션
   *    같은 딴 주제였다. 새 회차에서 이 사유로 많이 빠지면 로그에 드러난다.
   */
  /*
   * 【32주제 전면 개방 2026-09-07】사장님 지시: "모든 주제를 다 열어놔.
   * 어떤 키워드를 원하는지 모르잖아 사용자들은."
   *
   * 이 게이트는 원래 사장님 판(지원금·세금·보험)에 집중하려고 7주제로 좁혀 둔 것이다.
   * 그런데 이 보드는 사장님만 보는 것이 아니라 **사용자가 자기 주제를 골라 보는 판**이라,
   * 어느 주제를 원할지 모르는 채로 25종을 잘라 내면 그 사람들에게는 빈 판이 된다.
   * naver-blog-topics 의 32종을 그대로 싣는다 — 화면의 주제 고르개가 그 역할을 한다.
   *
   * 목록은 손으로 적지 않고 단일 출처에서 가져온다. 손으로 적으면 워크플로의
   * --topics= 와 어긋나고, 그 어긋남은 조용하다(발굴은 되는데 여기서 전부 걸러진다).
   * preemption-board-workflow.test.ts 가 두 곳을 대조한다.
   */
  const { NAVER_BLOG_TOPICS } = require('../src/utils/naver-blog-topics');
  const ACTIVE_TOPICS = new Set(NAVER_BLOG_TOPICS.map((entry) => entry.label));
  const beforeGate = merged.rows.length;
  const noSlot = merged.rows.filter((row) => row.openSlot != null && Number(row.openSlot) <= 0).length;
  const offLane = merged.rows.filter((row) => !ACTIVE_TOPICS.has(String(row.topic || ''))).length;
  /*
   * 죽은 행(2026-09-08, 사장님 "블로그로 날씨 같은 걸 찾아볼까?"): 카드로 답이 나오는
   * 검색어와 보강 AI 수익 판정 bad. 직전 보드 122행 중 30행이 'xx cc 날씨'·'송강 프로필'
   * 류였고 초황금이 붙어 있었다 — 등급이 검색량÷문서수뿐이라 의도를 못 본다.
   * 이월 행에도 걸리므로 이번 회차에 보드가 청소된다. 사유는 로그와 원장에 남긴다.
   */
  const deadReasons = new Map();
  merged.rows.forEach((row) => {
    const verdict = judgeDeadRow(row);
    if (verdict.dead) deadReasons.set(row, verdict.reason);
  });
  /*
   * 실용 게이트(2026-09-09, 사장님 "실용적으로 트래픽을 끌어올 수 있는 것만"). 보드 감사 결과 146행 중
   * 검색량 500~1천이 74행, 자리(1페이지 빈자리) 없는 황금비 행이 51행이었다. 황금비는 최소선일 뿐이다:
   *   · 검색량은 단일 출처 하한(preemption-gate.minSearchVolume, 1,000) 이상
   *   · 자리: 1페이지(1~10위) 빈자리가 실측됐거나, 정면 글이 2개 이하
   * 이월 행에도 걸린다 — 옛 회차 행이 새 기준을 못 넘으면 이번에 빠진다.
   */
  const { DEFAULT_PREEMPTION_THRESHOLDS } = require('../src/utils/preemption-gate');
  const minVolume = DEFAULT_PREEMPTION_THRESHOLDS.minSearchVolume;
  const facingOf = (row) => (row.serp && typeof row.serp.exactTitleHits === 'number' ? row.serp.exactTitleHits
    : (typeof row.facingPosts === 'number' ? row.facingPosts : null));
  const hasSeat = (row) => {
    const slot = row.openSlot == null ? null : Number(row.openSlot);
    const facing = facingOf(row);
    return (slot != null && slot >= 1 && slot <= 10) || (facing != null && facing <= 2);
  };
  /*
   * ── 선점 키워드는 '지금 검색량'으로 자르면 안 된다 (2026-09-12) ──
   *
   * 사장님: "지금 미리쓰면 나중에 몇월달에 트래픽이 몰릴가능성이있는 키워드를 알려주고
   * … 이건그냥 황금키워드를 그냥 카테고리별로 나눠놓은거자나".
   *
   * 실측으로 원인을 찾았다. 이 게이트가 검색량 하한(500)을 **지금 달 값**으로 봤다.
   * 그런데 12월에 터질 말은 9월엔 바닥이다 — '김장 시기'가 9월에 200이면 잘리고,
   * 11월이 되어서야 통과한다. 그때는 이미 상위가 정면 글로 찬 뒤다(실측: 검색량 1만↑
   * 9행 전부 상위 10개가 1~3주 전 글이었다). **선점하려는 바로 그 말을 "지금 작다"는
   * 이유로 잘라내고 있었다.**
   *
   * 그래서 하한을 **피크 검색량으로도** 볼 수 있게 한다. 부풀리기가 아니다:
   *   peakVolume = 지금 검색량 × (피크 비율 ÷ 마지막 완결 달 비율)  — 둘 다 데이터랩 실측
   * 그리고 아무 행에나 적용하지 않는다. 피크가 **앞으로 1~6개월 안**이고 평소의 2배
   * 이상일 때만이다(board-order 의 같은 창). 지난 피크로는 통과 못 한다.
   */
  const { estimatePeak, LEAD_MIN, LEAD_MAX, SEASONAL_MULTIPLIER } = require('../src/utils/board-order');
  const gateNow = new Date();
  /** 이 행을 자를 때 쓸 검색량. 앞으로 터질 계절이면 피크 값, 아니면 지금 값. */
  const gateVolume = (row) => {
    const current = Number(row.searchVolume) || 0;
    const peak = estimatePeak(row, gateNow);
    if (!peak) return current;
    const ahead = peak.monthsToPeak >= LEAD_MIN && peak.monthsToPeak <= LEAD_MAX;
    // 재작년이 다른 달이었으면 계절이 아니라 일회성 급등이다 — 부풀리지 않는다.
    if (!ahead || peak.peakRecurring === false || peak.peakMultiplier < SEASONAL_MULTIPLIER) return current;
    return Math.max(current, peak.peakVolume);
  };

  const lowVolume = merged.rows.filter((row) => gateVolume(row) < minVolume).length;
  const savedByPeak = merged.rows.filter((row) => Number(row.searchVolume) < minVolume && gateVolume(row) >= minVolume);
  const noSeat = merged.rows.filter((row) => !hasSeat(row)).length;
  merged.rows = merged.rows.filter((row) => (
    (row.openSlot == null || Number(row.openSlot) > 0)
    && ACTIVE_TOPICS.has(String(row.topic || ''))
    && !deadReasons.has(row)
    && gateVolume(row) >= minVolume
    && hasSeat(row)
  ));
  if (beforeGate !== merged.rows.length) {
    console.log(
      `  게이트      ${beforeGate} → ${merged.rows.length}행`
      + ` (자리없음 ${noSlot} · 폐지레인 ${offLane} · 죽은검색어 ${deadReasons.size} · 저볼륨<${minVolume} ${lowVolume} · 1페이지 자리 없음 ${noSeat}, 겹칠 수 있음)`,
    );
  }
  if (savedByPeak.length > 0) {
    console.log(`  선점 구제    지금은 작지만 곧 터질 ${savedByPeak.length}행을 살렸다`);
    savedByPeak.slice(0, 8).forEach((row) => {
      const peak = estimatePeak(row, gateNow);
      console.log(`    · ${row.keyword} — 지금 ${row.searchVolume} · 피크 ${peak.peakMonth}월 ${peak.monthsToPeak}개월 뒤 · 평소의 ${peak.peakMultiplier}배 → ${peak.peakVolume}`);
    });
  }

  /*
   * 광고 실측 접붙임(2026-09-09, 사장님 "광고 클릭률을 보는 게 중요"): 발행 행에 검색광고 실측(노출 광고 수·
   * 클릭률·클릭 수)이 비어 있으면 키워드도구로 채운다. 5개씩 한 콜, 캐시가 있어 회차마다 다시 묻지 않는다.
   * 키가 없으면 건너뛴다 — 회차를 죽이지 않는다. 지어내지 않는다(못 받으면 null 그대로).
   */
  try {
    const { EnvironmentManager } = require('../src/utils/environment-manager');
    const { getNaverSearchAdKeywordVolume, getNaverSearchAdBidPairs } = require('../src/utils/naver-searchad-api');
    const cfg = (typeof EnvironmentManager.getInstance === 'function' ? EnvironmentManager.getInstance() : new EnvironmentManager()).getConfig();
    const adConfig = {
      accessLicense: cfg.naverSearchAdAccessLicense || process.env.NAVER_SEARCH_AD_ACCESS_LICENSE || '',
      secretKey: cfg.naverSearchAdSecretKey || process.env.NAVER_SEARCH_AD_SECRET_KEY || '',
      customerId: cfg.naverSearchAdCustomerId || process.env.NAVER_SEARCH_AD_CUSTOMER_ID || '',
    };
    const need = merged.rows.filter((row) => row.adDepth == null);
    if (!adConfig.accessLicense || !adConfig.secretKey) {
      console.log(`  광고 실측    검색광고 키 없음 — ${need.length}행 건너뜀`);
    } else {
      let filled = 0; let adCalls = 0;
      for (let i = 0; i < need.length; i += 5) {
        const chunk = need.slice(i, i + 5);
        try {
          const vols = await getNaverSearchAdKeywordVolume(adConfig, chunk.map((row) => String(row.keyword)));
          adCalls += 1;
          const byKey = new Map((vols || []).map((v) => [String(v.keyword || '').replace(/\s+/g, ''), v]));
          for (const row of chunk) {
            const v = byKey.get(String(row.keyword).replace(/\s+/g, ''));
            if (!v) continue;
            if (typeof v.plAvgDepth === 'number') row.adDepth = v.plAvgDepth;
            if (typeof v.monthlyAvePcCtr === 'number') row.adCtrPc = v.monthlyAvePcCtr;
            if (typeof v.monthlyAveMobileCtr === 'number') row.adCtrMobile = v.monthlyAveMobileCtr;
            if (v.monthlyAvePcClkCnt != null || v.monthlyAveMobileClkCnt != null) {
              row.adClicks = (Number(v.monthlyAvePcClkCnt) || 0) + (Number(v.monthlyAveMobileClkCnt) || 0);
            }
            if (typeof v.plAvgDepth === 'number') filled += 1;
          }
        } catch (error) {
          console.log(`  !! 광고 실측 실패(계속) — ${String((error && error.message) || error).slice(0, 80)}`);
        }
      }
      console.log(`  광고 실측    ${need.length}행 중 ${filled}행 채움 (검색광고 ${adCalls}콜)`);
      /*
       * 입찰가 실측(2026-09-24, 사장님 "돈 될 만한 황금키워드가 절대 아냐"): 파워링크 3위 평균 입찰가를
       * 발행 행마다 잰다. 키워드도구엔 단가가 없어서(monthlyAveCpc 는 한 번도 온 적 없다) 돈 되는 말을
       * 가를 값이 이것뿐이다. 200행이면 50개씩 PC · 모바일 8콜. 입찰가는 광고주가 바꾸므로 이월 행까지
       * 매 회차 새로 잰다. 못 잰 행은 money 가 null — 화면은 배지를 안 그린다. 지어내지 않는다.
       */
      try {
        const { moneyBidOf, bidKey } = require('../src/utils/money-keywords');
        const bids = await getNaverSearchAdBidPairs(adConfig, merged.rows.map((row) => String(row.keyword)));
        merged.rows = merged.rows.map((row) => ({ ...row, money: moneyBidOf(bids.get(bidKey(row.keyword))) }));
        const tiers = { high: 0, mid: 0, low: 0, none: 0 };
        for (const row of merged.rows) if (row.money) tiers[row.money.tier] += 1;
        const unmeasured = merged.rows.filter((row) => !row.money).length;
        console.log(`  입찰가 실측  고단가(3,000원↑) ${tiers.high} · 중단가(1,000원↑) ${tiers.mid} · 저단가 ${tiers.low} · 광고 경쟁 없음(70원) ${tiers.none} · 못 잼 ${unmeasured}`);
      } catch (error) {
        console.log(`  !! 입찰가 실측 실패(계속) — ${String((error && error.message) || error).slice(0, 80)}`);
      }
    }
  } catch (error) {
    console.log(`  !! 광고 실측 단계 건너뜀 — ${String((error && error.message) || error).slice(0, 80)}`);
  }
  if (deadReasons.size > 0) {
    console.log(`  죽은 검색어 ${deadReasons.size}행 — 카드가 답하거나 수익 판정 bad:`);
    [...deadReasons.entries()].slice(0, 12).forEach(([row, reason]) => {
      console.log(`    · [${row.topic}] ${row.keyword} — ${reason}`);
    });
    if (deadReasons.size > 12) console.log(`    · … 외 ${deadReasons.size - 12}행`);
  }

  /*
   * 브랜드 도배 제한 (2026-09-06 사장님 지시 "②브랜드 도배 제한").
   *
   * 한 브랜드가 꼬리만 바꿔 여러 줄을 먹으면 보드가 그 업체 홍보판이 된다 —
   * 실측: "볼트업" 이 프로모션·회원카드·충전소·환경부카드로 4줄. 같은 앞 어절이
   * MAX 개를 넘으면(검색량 높은 순으로) 나머지를 버린다. 서로 다른 브랜드는 안 건드린다.
   *
   * 앞 어절로 묶는 이유: 무명 업체·브랜드명은 대개 키워드 맨 앞에 온다("볼트업 충전소",
   * "법률사무소 무아"→'법률사무소'). '법률사무소'·'산후조리원' 같은 업종어가 앞에 오면
   * 업종 전체가 2건으로 묶여 과하게 잘릴 수 있으나, 그런 저볼륨 업종어야말로 도배의
   * 온상이라 의도한 효과다. 검색량이 받쳐주는 일반어는 애초에 한두 줄뿐이라 영향 없다.
   */
  const BRAND_MAX = 2;
  const headOf = (row) => {
    const head = String(row.keyword || '').trim().split(/\s+/)[0] || '';
    return head.length >= 2 ? head : '';
  };
  // 앞 어절별로 묶어 **검색량 상위 BRAND_MAX 개**만 keep — 어느 것을 남길지 정한다.
  const byHead = new Map();
  for (const row of merged.rows) {
    const head = headOf(row);
    if (!head) continue;
    if (!byHead.has(head)) byHead.set(head, []);
    byHead.get(head).push(row);
  }
  const keep = new Set();
  const brandDropped = [];
  for (const [head, list] of byHead) {
    if (list.length <= BRAND_MAX) { list.forEach((r) => keep.add(r)); continue; }
    [...list].sort((a, b) => (Number(b.searchVolume) || 0) - (Number(a.searchVolume) || 0))
      .slice(0, BRAND_MAX).forEach((r) => keep.add(r));
    brandDropped.push(`${head}×${list.length}`);
  }
  // 원래 순서는 유지하고, 컷 대상만 뺀다(앞 어절 없는 행은 그대로 통과).
  const beforeBrand = merged.rows.length;
  merged.rows = merged.rows.filter((row) => !headOf(row) || keep.has(row));
  if (beforeBrand !== merged.rows.length) {
    console.log(`  브랜드 도배  ${beforeBrand} → ${merged.rows.length}행 (앞어절 ${BRAND_MAX}건 초과 컷: ${brandDropped.join(', ')})`);
  }

  /*
   * 최종 정렬 — 검색량 큰 순 (2026-09-06 사장님 방향 "검색량이 많아야 그만큼
   * 가져오는 게 많다 · 다른 툴이 못 주는 고수 키워드를 보여주는 거지").
   *
   * 예전엔 배치가 낸 순서(tier 순, 층 안에서 저볼륨이 섞임)라 검색량 120~390 무명
   * 키워드가 맨 앞이고 트래픽 큰 실용 키워드(기아 EV7 5,190)는 뒤에 묻혔다. 무료
   * 5건 맛보기도 그 저볼륨을 보여줬다.
   *
   * **자리(상위 가능성)는 이미 게이트가 보장한다** — 발행까지 온 행은 전부 자리
   * 없는 것(openSlot<=0)이 걸러졌고 소음 비율도 통과했다. tier 는 자리의 '종류'일 뿐
   * 우열이 아니라서 정렬 키로 쓰지 않는다(top3 의 120 보다 golden-ratio 의 5,190 이
   * 먼저다). 검색량이 같거나 없으면 tier 로만 가른다(자리 확실한 층을 앞에).
   *
   * 그런데 "지금 검색량 큰 순"은 틀렸다(사장님 실측 2026-09-07). 앞줄 5개가 전부
   * 비율 1.0~2.7 레드오션이었다 — 주민세 납부기간은 검색 27,110 에 문서 26,916.
   * openSlot 게이트가 자리를 보장한다지만 상위 10개 정면 일치 10/10 을 그대로
   * 앞에 세우고 있었다(재 놓고 안 쓰던 값). 그리고 27,110 은 8월 피크의 3% 였다.
   * 그래서 둘을 바꾼다 — ① 상위 포화(정면 8/10↑)는 뒤로 ② 피크 검색량으로 줄.
   * 계산은 board-order 가 단일 출처다(테스트로 잠갔다).
   */
  const tierRank = (t) => {
    const i = TIER_ORDER.indexOf(String(t || ''));
    return i < 0 ? TIER_ORDER.length : i;
  };

  /*
   * 시계열이 **아예 없는** 행을 채운다(2026-09-07).
   *
   * 처음엔 "12개월 안 되는 28행"을 채우려 했는데 실측이 달랐다 — 그중 23행은
   * 잰 것이다. 저볼륨 키워드라 데이터랩이 점을 1~11개만 준 것이고(검색 없는 달이
   * 빠진다), 다시 물어도 같다. 매 회차 그 23행에 예산을 태우면 낭비다.
   * 채울 것은 한 번도 안 물어본 행뿐이다(실측 5행). 물어봤는데 못 받은 행은
   * demandSeriesCheckedAt 을 남겨 30일은 다시 안 묻는다.
   * 키가 없으면 건너뛴다(회차를 죽이지 않는다). 예산은 회차당 --seriesBudget(기본 60).
   */
  /*
   * 키는 환경변수 → 앱 설정(config.json) 순으로 찾고, API HUB 키만 있어도 잰다(2026-09-15).
   * 앱 이 PC 판에서는 환경변수가 비어 있어 옛 키가 있는 사용자도 이 단계를 건너뛰었다.
   */
  const seriesBudget = Number(arg('seriesBudget')) || 60;
  const RECHECK_MS = 30 * 24 * 3600 * 1000;
  const hasSeries = (row) => Array.isArray(row.demandSeries) && row.demandSeries.length > 0;
  const recentlyChecked = (row) => {
    const at = Date.parse(row.demandSeriesCheckedAt || '');
    return Number.isFinite(at) && Date.now() - at < RECHECK_MS;
  };
  const lacking = merged.rows.filter((row) => !hasSeries(row) && !recentlyChecked(row));
  if (((openApi.clientId && openApi.clientSecret) || seriesHubConfigured) && lacking.length > 0) {
    let filled = 0;
    let failed = 0;
    const filledBy = new Map();
    const checkedAt = new Date().toISOString();
    for (const row of lacking.slice(0, seriesBudget)) {
      try {
        const analyzed = await analyzeDemandWithRecency(row.keyword, openApi);
        const points = Array.isArray(analyzed.points) ? analyzed.points : [];
        if (points.length > 0) {
          filledBy.set(row.keyword, {
            demandSeries: points.map((pt) => ({ period: pt.period, ratio: Math.round(pt.ratio * 10) / 10 })),
            demandAsOf: analyzed.recency.asOf || null,
            latestVsPeakPct: analyzed.recency.latestVsPeakPct ?? null,
            monthsSincePeak: analyzed.recency.monthsSincePeak ?? null,
            recencySummary: analyzed.recency.summary || '',
            trendLabel: row.trendLabel || analyzed.shape.label || '',
            demandSeriesCheckedAt: checkedAt,
          });
          filled += 1;
        } else {
          // 점이 0개 — 물어봤다는 표식만 남긴다. 30일 뒤에 다시 묻는다.
          filledBy.set(row.keyword, { demandSeriesCheckedAt: checkedAt });
          failed += 1;
        }
      } catch {
        failed += 1; // 한 행이 실패해도 나머지는 잰다. 표식은 안 남긴다 — 다음 회차에 다시.
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    merged.rows = merged.rows.map((row) => (filledBy.has(row.keyword) ? { ...row, ...filledBy.get(row.keyword) } : row));
    console.log(
      `  시계열 보강  미측정 ${lacking.length}행 중 ${filled}행 채움`
      + `${failed > 0 ? ` · 실패 ${failed}` : ''}`
      + `${lacking.length > seriesBudget ? ` · 예산 ${seriesBudget} 초과 ${lacking.length - seriesBudget}행은 다음 회차` : ''}`,
    );
  } else if (lacking.length > 0) {
    console.log(`  시계열 보강  건너뜀 — 오픈 API 키(옛 키 또는 API HUB) 없음 (${lacking.length}행 미측정)`);
  }

  // Budget is independent of the monthly series backfill, never of SERP freshness.
  const enrichedTrends = await enrichGoldenTrends(merged.rows, rejections, prevPayload?.trendCandidates || [], {
    config: openApi,
    budget: preparedTrends.remainingBudget,
    skipKeywords: preparedTrends.attemptedKeywords,
  });
  merged.rows = enrichedTrends.rows;
  console.log(`  단기 추세    최근 7일 / 직전 7일 · 상승 ${merged.rows.filter(row => row.shortTermTrend.status === 'rising').length} · 미확인 ${merged.rows.filter(row => row.shortTermTrend.status === 'unknown').length}`);

  merged.rows = orderForPublish(merged.rows, { now: new Date(), tierRank });
  const recurringCount = merged.rows.filter((row) => row.peakRecurring === true && Number(row.peakMultiplier) >= 2).length;
  const oneOffCount = merged.rows.filter((row) => row.peakRecurring === false && Number(row.peakMultiplier) >= 2).length;
  const saturatedCount = merged.rows.filter((row) => row.frontalSaturated).length;
  console.log(
    `  줄세우기    곧 터질 계절 먼저 · 2년 반복 계절 ${recurringCount}행 · 일회성 급등 ${oneOffCount}행(시기 안 적음)`
    + ` · 상위 포화(정면 8/10↑) ${saturatedCount}행은 뒤로`,
  );

  console.log(
    `  누적        신규 ${merged.fresh} + 이월 ${merged.carried}(≤${carryDays}일)`
    + `${merged.expired > 0 ? ` · 만료 ${merged.expired}` : ''}`
    + `${merged.grafted > 0 ? ` · 보강 접붙임 ${merged.grafted}` : ''}`
    + ` = 총 ${merged.rows.length}행 (목표 200)`,
  );

  const mergedTopics = new Set(merged.rows.map((row) => row.topic).filter(Boolean));
  /*
   * 무료 맛보기 5건 — **하루 동안 고정한다**(사장님 지시 2026-08-20).
   *
   * "5건을 랜덤으로 보여주면 굳이 구매 안 해도 새로고침하면 새 키워드를 볼 수
   * 있다고 생각한다고." 맞다. 보드는 15분마다 갱신되니 상위 5건을 그냥 잘라
   * 주면 새로고침이 곧 무료 발굴이 된다.
   *
   * 브라우저에 저장하는 방식으로는 못 막는다 — 지우거나 시크릿창을 열면 그만이다.
   * 그래서 발행본에 박아 넣고, 같은 날(KST)이면 직전 발행본의 것을 그대로 쓴다.
   * 날짜가 바뀌면 그날의 상위 5건으로 새로 뽑는다.
   */
  const kstDay = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
  const previousSample = prevPayload && prevPayload.freeSample;
  /*
   * 같은 날이면 직전의 다섯을 이어받되 **보드에서 사라진 자리는 메운다.**
   *
   * 전에는 직전 것을 통째로 재사용했다. 그런데 보드 행은 회차마다 바뀐다(신규·이월·만료) —
   * 실측(발행 2026-09-09, 행 43개): 그 다섯 중 보드에 남은 것이 '제주렌트카 본사' 하나뿐이라
   * 비로그인 방문자가 카드를 **한 장만** 봤다(사장님 "황금키워드는 1개만 보인다고 문의왔어요").
   * 화면은 순번이 아니라 이름으로 잠금을 푸니까 이름이 없으면 그대로 잠긴다.
   *
   * 하루 고정의 뜻은 그대로다 — 살아남은 이름은 안 바뀐다. 채우는 건 사라진 자리뿐이다.
   */
  const carried = previousSample && previousSample.day === kstDay ? previousSample.keywords : null;
  const freeSample = { day: kstDay, keywords: repairFreeSample(merged, carried) };

  // Fresh + carried rows must pass the same title repair before every publication.
  const titleRepair = repairGoldenBoardTitles({ rows: merged.rows, trendCandidates: enrichedTrends.trendCandidates });
  merged.rows = titleRepair.board.rows;
  enrichedTrends.trendCandidates = titleRepair.board.trendCandidates;
  console.log(`  제목 교정    ${titleRepair.stats.changed}행 · 근거 부족 제목 보류 ${titleRepair.stats.withheld}행`);

  const payload = {
    ...publicationMetadata(prevPayload, new Date().toISOString(), arg('publicationMode', 'full')),
    freeSample,
    generator: 'preemption-board-batch',
    topicsTotal: board.topicsTotal ?? 32,
    topicsWithRows: mergedTopics.size,
    verified: board.verified ?? null,
    rows: merged.rows,
    trendCandidates: enrichedTrends.trendCandidates,
    reference,
    /*
     * 쇼핑 레인으로 라우팅된 키워드 — 조용히 사라지면 "왜 줄었나"를 화면이
     * 설명할 수 없다. 실측 근거(reasons)와 함께 그대로 내보낸다. 화면은
     * "쇼핑 커넥트 소관 N건" 안내와 목록으로 쓴다. 없으면 빈 배열.
     */
    routedShopping: (Array.isArray(board.routedShopping) ? board.routedShopping : []).map((row) => ({
      topic: row.topic || '',
      keyword: row.keyword,
      searchVolume: row.searchVolume ?? null,
      reasons: Array.isArray(row.reasons) ? row.reasons : [],
    })),
  };

  if (payload.rows.length === 0) {
    console.error('거부 — 최종 게이트 통과 행이 없어 기존 보드를 그대로 둡니다.');
    process.exit(4);
  }

  if (hasFlag('requireFreshRows') && !payload.rows.some(row => withEvidence.some(fresh =>
    trendKey(row) === trendKey(fresh) && row.measuredAt === fresh.measuredAt))) {
    console.error('거부 — 최종 게이트를 통과한 신규 실측이 없어 기존 발행본을 유지합니다.');
    process.exit(4);
  }

  if (hasFlag('dryRun')) {
    console.log('\ndryRun — 파일을 쓰지 않고 종료합니다.');
    console.log('상위 5행:');
    payload.rows.slice(0, 5).forEach((r) => console.log(`  · [${r.topic}] ${r.keyword} — ${r.tierLabel}`));
    console.log(`참고용(2군) ${payload.reference.length}행:`);
    payload.reference.slice(0, 5).forEach((r) => console.log(`  · [${r.topic}] ${r.keyword} — ${r.note}`));
    process.exit(0);
  }

  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, JSON.stringify(payload, null, 1), 'utf8');
  console.log(`\n발행: ${dest}`);
  console.log('  이 파일은 커밋·배포해야 사이트에 반영된다.');
}

// main 이 async 라 거절을 잡지 않으면 조용히 0 으로 끝난다 — 실패는 실패로 끝내야 CI 가 안다.
if (require.main === module) main().catch((error) => {
  console.error(`발행 실패: ${error && error.stack ? error.stack : error}`);
  process.exit(1);
});

module.exports = { toPublicRow, enrichShortTermTrends, enrichGoldenTrends, canCarryTrendOnly, prepareTrendOnlyRound, publicationMetadata };
