#!/usr/bin/env node
/**
 * 선점 배치에 넣을 **실측 후보**를 32개 주제 전부에서 뽑는다.
 *
 * 왜 발굴기(run-core-golden-ingest)를 안 쓰나:
 *   ① 발굴기가 아는 카테고리는 29개뿐이라 10개 주제가 통째로 0건이 된다.
 *   ② 발굴기 결과는 연예·트렌드로 쏠린다. 그건 실시간 검색어에 이미 있고
 *      사장님이 매일 따로 올리는 것과도 겹쳐서 값이 없다.
 *
 * 대신 이렇게 뽑는다 — 전부 실측이고, 조합해서 만들어 내지 않는다:
 *   주제 씨앗어 → 검색광고 연관키워드(실측 검색량) + 네이버 자동완성(실측)
 *              → 롱테일 우선 정렬 → 블로그 문서수 실측 → 비율로 거르기
 *
 * 유형은 대체로 **라벨로 붙인다**. 롱테일만 값진 게 아니다 —
 * 시즌성·에버그린·실시간 전부 쓸모가 다르므로 보여주고 화면에서 고르게 한다.
 * 유형 판정은 데이터랩 24개월 월별 실측 시계열이 한다(keyword-demand-shape).
 *
 * 거르는 것은 둘이다:
 *   ① **자리가 없는 것**(문서수 ≫ 검색량)
 *   ② **식어가는 것**(declining) — 자리가 있어도 사람이 안 온다.
 *      예전에는 이것도 라벨로만 붙였고, 그 결과 통과 26건 중 7건이 이미 꺾인
 *      키워드였다. 월 검색량은 지난 한 달의 총합이라 방향이 안 보인다.
 *
 * Bright Data 는 안 쓴다. SERP 판정은 다음 단계(preemption-board-batch.js)다.
 *
 * 사용:
 *   node scripts/preemption-candidates.js --topics=반려동물,건강·의학 --perTopic=12 --out=c.json
 *   node scripts/preemption-candidates.js --all --perTopic=10 --out=c.json
 */
'use strict';

require('ts-node/register/transpile-only');
require('./load-project-env').loadProjectEnv();

const fs = require('fs');
const path = require('path');
const {
  BLOG_TOPIC_COVERAGE,
  topicsWithoutCoverage,
  oversizedSeedTerms,
} = require('../src/utils/blog-topic-coverage');
/*
 * 계절 씨앗 — 피크 1~4개월 앞인 것만 이 회차에 얹는다(사장님 2026-09-07 "검색량이
 * 폭발적이면서 상위노출이 되어야" · "대량으로 있어야"). 기존 씨앗은 상시 어휘라
 * 계절성이 0이었다. 실측: 계절 씨앗 10개 → 검색량 3,000↑ 118개.
 */
const { seasonalSeedsForTopic, seasonalSeedProblems } = require('../src/utils/seasonal-seeds');
/*
 * 씨앗 창고 — 검색광고가 공식으로 내주는 month·event·biztpId 를 긁어 둔 것
 * (build-seed-db.js, 실측 85,534개 · 3,000↑ 17,760). 손으로 적은 씨앗만으로는
 * 밭이 좁다는 사장님 지적(2026-09-07 "씨앗은 방대할수록 좋지 않니")에 대한 답이다.
 * 창고가 없으면 조용히 0개 — 기존 씨앗으로 그대로 돈다.
 */
const { loadSeedDb, pickSeeds, seedDbAgeDays, topicOfSeed } = require('../src/utils/seed-db');
const { createInterval, mapWithConcurrency } = require('../src/utils/rate-limited-pool');
const { titleCoverage, DEFAULT_SERP_THRESHOLDS: SERP_THRESHOLDS } = require('../src/utils/serp-winnability');
// 검색량 하한은 게이트가 단일 출처다. 여기 숫자를 따로 적으면 두 값이 갈라지고,
// 후보가 전부 게이트에서 탈락하는 걸 BD 크레딧을 태워서야 알게 된다.
const { DEFAULT_PREEMPTION_THRESHOLDS } = require('../src/utils/preemption-gate');
const { judgeCompleteness } = require('../src/utils/keyword-completeness');
const { analyzeKeywordSignals, sortWeight } = require('../src/utils/keyword-intent');
const { pickMeasureSample } = require('../src/utils/candidate-sample');
const { sharesSeedToken } = require('../src/utils/seed-drift');
const { judgeEphemeralKeyword, judgeAnswerCardKeyword } = require('../src/utils/preemption-supply-guards');
const { isMoneyTopic, orderSeedsByBid, bidKey, bidValue } = require('../src/utils/money-keywords');
const { shardTopics, defaultTopicConcurrency } = require('./candidate-shards');
const { collectCurrentSeeds, reserveCurrentSeeds, prioritizeCurrentSample, exactMeasuredVolume, sourceForExpansion } = require('./preemption-current-sources');

function readOptionalJson(file) {
  if (!file || !fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return null; }
}

function arg(name, fallback = '') {
  const found = process.argv.find((a) => a.startsWith(`--${name}=`));
  return found ? found.slice(name.length + 3) : fallback;
}
const hasFlag = (name) => process.argv.includes(`--${name}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 어절 수. 짧은 말은 이미 점령돼 있어 선점 대상이 아니다. */
const wordCount = (keyword) => String(keyword).trim().split(/\s+/).filter(Boolean).length;

/** 지금 실시간에 올라와 있는 것은 선점이 아니다. */
/** 직전 발행 보드 로드 — URL 이면 fetch, 아니면 파일. 실패는 호출측이 처리. */
async function loadBoardForPromotion(source) {
  if (/^https?:/.test(source)) {
    const res = await fetch(source, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`보드 조회 실패 (${res.status})`);
    return await res.json();
  }
  return JSON.parse(fs.readFileSync(path.resolve(source), 'utf8'));
}

function loadRealtime(signalsPath) {
  if (!signalsPath || !fs.existsSync(signalsPath)) return new Set();
  try {
    const data = JSON.parse(fs.readFileSync(signalsPath, 'utf8'));
    const set = new Set();
    for (const lane of data.lanes || []) {
      for (const item of lane.items || []) {
        const keyword = String(item.keyword || item.title || '').replace(/\s+/g, '');
        if (keyword) set.add(keyword);
      }
    }
    return set;
  } catch {
    return new Set();
  }
}

/** 창고의 주제별 씨앗 수 — 샤드 균형의 무게. 창고가 없거나 못 읽으면 null(라운드로빈). */
function seedWeightsByTopic(allTopics) {
  try {
    const db = loadSeedDb();
    if (!db || !Array.isArray(db.seeds)) return null;
    const weights = Object.fromEntries(allTopics.map((t) => [t, 0]));
    for (const seed of db.seeds) {
      const t = topicOfSeed(seed);
      if (t && Object.prototype.hasOwnProperty.call(weights, t)) weights[t] += 1;
    }
    return weights;
  } catch {
    return null;
  }
}

async function main() {
  const uncovered = topicsWithoutCoverage();
  if (uncovered.length > 0) {
    console.error(`씨앗어가 없는 주제가 있다: ${uncovered.join(', ')}`);
    process.exit(2);
  }
  const oversized = oversizedSeedTerms();
  if (oversized.length > 0) {
    // 15자를 넘으면 검색광고가 잘라서 **다른 키워드의** 연관어를 준다. 조용히 틀린다.
    console.error(`15자를 넘는 씨앗어: ${oversized.map((o) => `${o.topic}/${o.term}`).join(', ')}`);
    process.exit(2);
  }
  const seasonalProblems = seasonalSeedProblems();
  if (seasonalProblems.length > 0) {
    // 계절 씨앗 표도 같은 규칙(주제 라벨·15자)이다. 틀린 채 돌면 조용히 0건이 난다.
    console.error(`계절 씨앗 표 결함: ${seasonalProblems.join(' · ')}`);
    process.exit(2);
  }

  const { EnvironmentManager } = require('../src/utils/environment-manager');
  const manager = typeof EnvironmentManager.getInstance === 'function'
    ? EnvironmentManager.getInstance()
    : new EnvironmentManager();
  const config = manager.getConfig();
  const searchAd = {
    accessLicense: config.naverSearchAdAccessLicense,
    secretKey: config.naverSearchAdSecretKey,
    customerId: config.naverSearchAdCustomerId,
  };
  const openApi = { clientId: config.naverClientId, clientSecret: config.naverClientSecret };
  // API HUB 키만 있는 사용자도 돈다(2026-09-15) — 문서수 · 데이터랩 호출은 naverApiFetch 가 HUB 로 바꿔 보낸다.
  const { isApiHubConfigured } = require('../src/utils/naver-api-hub');
  if (!searchAd.accessLicense || (!openApi.clientId && !isApiHubConfigured())) {
    console.error('네이버 검색광고·오픈 API 자격증명이 필요합니다.');
    process.exit(2);
  }

  const { getNaverSearchAdKeywordSuggestions, getNaverSearchAdKeywordVolume, getNaverSearchAdBidPairs } = require('../src/utils/naver-searchad-api');
  const { selectSearchAdAccountFromEnv } = require('../src/utils/searchad-account-pool');
  const { getNaverAutocompleteKeywords } = require('../src/utils/naver-autocomplete');
  const { getNaverBlogDocumentCount, isDocumentCountCapped, takeRecentBlogTitles } = require('../src/utils/naver-blog-api');
  // 2027-01-25 부터 네이버가 '200 이상'이라고만 답한 말: 수는 모르지만 200 으로도 비율에 못 미치면 자리를 재지 않는다. 나머지는 SERP 가 자리로 판정한다.
  const tooBigForVolume = (row) => isDocumentCountCapped(row.keyword) && (row.searchVolume || 0) / 200 < minRatio;
  const { analyzeDemandWithRecency } = require('../src/utils/keyword-demand-shape');

  const perTopic = Number(arg('perTopic')) || 10;
  const minWords = Number(arg('minWords')) || 3;
  const minVolume = Number(arg('minVolume')) || DEFAULT_PREEMPTION_THRESHOLDS.minSearchVolume;
  /*
   * 문서수 절대 상한 — BD 를 태울 가치가 없는 밭만 자른다. 자리 판정이 아니다.
   *
   * 30,000 이었다. 2026-08-11 SERP 실측에서 문서 47,509('윈도우11 설치비용')와
   * 40,560('미니멀라이프 반대')이 CONTESTED(자리 있음)로 나와서 올렸다.
   * 실측한 범위가 거기까지라 50,000 으로 둔다 — 그 위는 아직 안 재봤다.
   */
  const maxDocumentCount = Number(arg('maxDocumentCount')) || 50000;
  /*
   * 검색량 대비 문서수 하한 — 게이트와 **같은 값**을 쓴다.
   * 예전에 후보 하한과 게이트 하한이 갈라져 후보 30건이 전량 탈락했고,
   * 그걸 BD 크레딧 30건 태우고서야 알았다. 기본값은 게이트에서 가져온다.
   */
  const minRatio = Number(arg('minRatio')) || DEFAULT_PREEMPTION_THRESHOLDS.minVolumeToDocumentRatio;
  const perSeed = Number(arg('perSeed')) || 3;
  /*
   * 문서수를 몇 배수까지 훑을 것인가.
   * 비율을 만족하는 후보는 드물다(실측 304건 중 11건). 좁게 훑으면 주제당 0건이
   * 되므로 넉넉히 재고 조건에 맞는 것만 담는다. 문서수 조회는 무료다.
   */
  // 무료 선별이 붙어 더 깊이 훑어도 BD 비용이 안 는다. 병렬화로 시간도 여유가 생겼다.
  const scanWidth = Number(arg('scanWidth')) || 28;
  const secondarySeeds = Number(arg('secondarySeeds')) || 12;
  const outPath = arg('out') || 'preemption-candidates.json';
  /** 탈락분까지 포함한 실측 원장. 게이트 하한을 숫자로 고르기 위한 것이다. */
  const measureLogPath = arg('measureLog');
  const measureLog = measureLogPath ? [] : null;
  const realtime = loadRealtime(arg('signals'));
  const currentSeeds = collectCurrentSeeds({
    briefs: readOptionalJson(arg('currentBriefs')),
    signals: readOptionalJson(arg('signals')),
    benchmarks: readOptionalJson(arg('currentBenchmarks')),
  });
  /*
   * 굶은 주제 구제선(2026-08-22).
   *
   * 실측: 보드 167행 중 영화 33·주제 선택 안 함 39 로 두 주제가 43% 였고,
   * 건강·의학·스포츠·비즈니스·경제는 1~2건이었다. 깔때기를 재 보니 범인은
   * 씨앗 수도(32주제 331개, 영화는 7개로 33건을 냈다) 스캔 폭도 아니었다.
   * 무료 선별이 주제당 110건 중 87건(79%)을 **SERP 에 태워 보지도 않고**
   * 잘라내고 있었다. 그 문지기는 정면 글 2건이면 자르는 규칙인데, 글이 이미
   * 쌓인 주제는 거의 다 걸린다.
   *
   * 그래서 보드에 이미 실린 행이 적은 주제만 그 문턱을 올린다. 자리 판정은
   * 여전히 SERP 가 한다 — 여기서 하는 일은 "재 보지도 않고 버리는 것"을
   * 멈추는 것뿐이다. 사장님 지시: "노출 추적을 참고해서 상위에 정말 자리가
   * 있는지 확인해 줘야 된다."
   */
  const starvedFloor = Number(arg('starvedFloor')) || 5;
  const starvedFacing = Number(arg('starvedFacing')) || 4;

  const allTopics = hasFlag('all')
    ? BLOG_TOPIC_COVERAGE.map((e) => e.topic)
    : arg('topics').split(',').map((t) => t.trim()).filter(Boolean);
  if (allTopics.length === 0) {
    console.error('--topics=주제1,주제2 또는 --all 이 필요합니다.');
    process.exit(2);
  }

  /*
   * 여러 러너로 쪼개 돈다(2026-09-07).
   *
   * 왜: 첫 32주제 회차 실측이 발굴 한 스텝에 2시간 56분, 회차 전체 4시간 11분이었다.
   * 잡 제한이 300분이라 여유가 49분뿐이다. 그런데 늘려야 할 것은 표본이다 —
   * 자동완성이 만든 문장 197,889개 중 검색량을 재 본 것이 19,200개(9.7%)뿐이라,
   * **이미 만들어 놓고 안 본 90%** 가 그대로 버려지고 있었다.
   *
   * 한 잡에서 표본을 늘리면 제한에 걸려 회차가 통째로 0행이 된다. 러너를 나누면
   * 러너당 요청 속도는 그대로 두고(네이버에 더 세게 두드리지 않는다) 벽시계만
   * 1/N 이 된다. 주제 목록 자체는 워크플로에 한 벌만 적고 여기서 나눈다 —
   * 목록을 매트릭스에 흩어 적으면 발행의 ACTIVE_TOPICS 와 대조할 수가 없다.
   */
  const shards = Number(arg('shards')) || 1;
  const shardIndex = Number(arg('shard')) || 0;
  /*
   * 샤드 균형(2026-09-08 실측): 라운드로빈은 스포츠(완결 1,403) 같은 무거운 주제를 한 샤드에 몰아
   * 그 샤드만 240분 상한에 걸렸다. 창고의 주제별 씨앗 수를 무게로 삼는다 — 모든 샤드가 같은
   * 창고 아티팩트를 읽으므로 배정도 같다. 창고가 없으면 예전 라운드로빈.
   */
  const topicWeights = shards > 1 ? seedWeightsByTopic(allTopics) : null;
  const topics = [...(shards > 1 ? shardTopics(allTopics, shardIndex, shards, topicWeights) : allTopics)]
    .sort((a, b) => Number(b === '비즈니스·경제') - Number(a === '비즈니스·경제'));
  if (shards > 1) {
    console.log(`샤드 ${shardIndex + 1}/${shards} — 전체 ${allTopics.length}주제 중 ${topics.length}개를 맡는다${topicWeights ? ' (씨앗 수 균형)' : ' (라운드로빈)'}`);
    console.log(`  ${topics.map((t) => (topicWeights ? `${t}(${topicWeights[t] || 0})` : t)).join(' · ')}`);
  }
  if (topics.length === 0) {
    console.log('이 샤드가 맡은 주제가 없다 — 빈 결과를 남기고 정상 종료한다.');
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(path.resolve(outPath), JSON.stringify({
      generatedAt: new Date().toISOString(),
      filters: { minWords, minVolume },
      starvedTopics: [],
      report: [],
      topics: {},
    }, null, 1), 'utf8');
    return;
  }

  console.log('='.repeat(76));
  console.log(`선점 후보 발굴 — ${topics.length}개 주제 · 주제당 최대 ${perTopic}건`);
  console.log(`거르기: 검색량 ${minVolume} 이상 · 문서수 절대상한 ${maxDocumentCount.toLocaleString('ko-KR')} · 씨앗당 최대 ${perSeed}건`
    + (minRatio > 0 ? ` · 비율 ${minRatio} 이상` : ' · 비율 컷 없음'));
  console.log('자리 유무 판정은 다음 단계인 Bright Data SERP 가 한다 — 여기서 미리 버리지 않는다.');
  console.log('비율은 최소선이다 — 문서수가 검색량보다 많으면 뺀다. 자리의 최종 판정은 SERP 가 한다.');
  console.log(`유형: 데이터랩 30일 실측 시계열로 에버그린·떡상·단발성·시즌성 분류 · 롱테일 기준 어절 ${minWords}개`);
  console.log('='.repeat(76));

  const byTopic = {};
  const report = [];
  let trendWarned = false;

  /*
   * 보드를 **주제 루프보다 먼저** 읽는다. 아래 승격 단계가 어차피 같은 보드를
   * 읽지만 그건 루프가 끝난 뒤라, 루프 안에서 "이 주제가 굶었나"를 알 수 없었다.
   * 실패하면 굶은 주제 없음으로 간주하고 그대로 진행한다 — 이것 때문에 회차를
   * 죽이지 않는다.
   */
  let boardCached = null;
  const starvedTopics = new Set();
  if (arg('board')) {
    try {
      boardCached = await loadBoardForPromotion(arg('board'));
      const counts = new Map();
      for (const row of (boardCached.items || boardCached.rows || [])) {
        const t = String(row.topic || '').trim();
        if (t) counts.set(t, (counts.get(t) || 0) + 1);
      }
      for (const topic of topics) {
        if ((counts.get(topic) || 0) < starvedFloor) starvedTopics.add(topic);
      }
      console.log(`굶은 주제 ${starvedTopics.size}개 (보드 ${starvedFloor}행 미만) — 무료 선별 문턱을 정면 ${starvedFacing}건으로 올린다`);
      if (starvedTopics.size > 0) console.log(`  ${[...starvedTopics].join(' · ')}`);
    } catch (error) {
      console.log(`  !! 보드 조회 실패(굶은 주제 구제 없이 계속): ${String((error && error.message) || error).slice(0, 80)}`);
    }
  }

  /*
   * 주제를 **동시에** 훑는다. 주제끼리는 아무 상관이 없는데 예전에는 1번이 끝나야
   * 2번을 시작해서 32주제에 63분이 걸렸다(실측). 그 시간은 계산이 아니라 네트워크
   * 왕복을 하나씩 기다린 것이다 — 주제당 약 190회 호출.
   *
   * 그냥 동시에 돌리면 초당 호출이 배로 뛰어 네이버가 429 를 준다. 그래서 호출
   * 사이 sleep 을 **API 별 공용 간격기**로 바꿨다. 몇 개가 동시에 돌든 그 API 로
   * 나가는 호출은 정해진 간격 이상 벌어진다 — 속도 제한은 그대로인데 기다리는
   * 시간이 겹쳐 사라진다. 간격 값은 예전 sleep 과 같다.
   */
  /*
   * 6 으로 둔다. 동시 실행을 올려도 **초당 호출은 안 는다** — 아래 공용 간격기가
   * API 별 속도를 묶기 때문이다. 늘어나는 것은 기다리는 시간이 겹치는 정도뿐이라,
   * 이 배치처럼 지연이 지배적인 곳에서는 그만큼 그대로 빨라진다.
   * 천장은 간격기다: 문서수 120ms → 초당 8.3건이 이 회차의 하한 시간을 정한다.
   *
   * 샤드 회차는 맡은 주제를 전부 한꺼번에 돌린다(2026-09-24). 6개로 두면 앞의 6개가 마감까지
   * 다 쓰고 7번째부터 구절 0개로 끝났다 — 비즈니스·경제 · 건강·의학이 그 자리였다(candidate-shards.js).
   */
  const concurrency = Number(arg('concurrency')) || defaultTopicConcurrency({ shards, topicCount: topics.length });
  /*
   * 벽시계 마감 (2026-09-15).
   *
   * 실사고: 09-12 부터 발굴 샤드 4개가 **매 회차 240분 제한에 걸려 잘렸다.** 황금키워드 보드가
   * 09-09 이후 6일간 안 바뀌었다. 잘리면 주제 하나도 못 끝내 partial 조차 없고, 합치기가
   * "쓸 수 있는 샤드가 하나도 없다"로 죽는다 — 4시간 태우고 빈손이다.
   *
   * 원인은 둘이 곱해진 것이다: 자동완성 한 번이 3초(09-07) → 21초(검색광고 폴백이 20초 abort 까지
   * 매달림)로 늘었고, 표본 상한을 6.7배 열어 샤드당 확장 씨앗이 902 → 2,361+ 로 늘었다.
   * 21초 × 2,361 = 13.8시간. 어느 쪽을 고쳐도 상한 없이 도는 한 언젠가 또 잘린다.
   *
   * 그래서 스크립트 스스로 마감을 지킨다. 마감이 오면 **새 씨앗을 더 넓히지 않고**, 그때까지
   * 모은 문장으로 실측·저장까지 정상 경로로 끝낸다. 깃허브가 죽이는 것이 아니라 스스로 끝내므로
   * 아티팩트가 올라가고 합치기가 산다. 잘라 낸 것은 로그에 남긴다 — 조용한 상한은 두지 않는다.
   *
   * 기본 0 = 마감 없음(예전과 같음). 워크플로가 잡 제한(240분)보다 넉넉히 앞선 값을 준다.
   */
  const deadlineMinutes = Number(arg('deadlineMinutes')) || 0;
  const deadlineAt = deadlineMinutes > 0 ? Date.now() + deadlineMinutes * 60_000 : Infinity;
  const pastDeadline = () => Date.now() >= deadlineAt;
  const deadlineCuts = [];   // 무엇을 얼마나 잘랐나 — 끝에 한 줄로 밝힌다
  /*
   * 실측 단계의 **하드 스톱** (2026-09-15 검증에서 드러난 것).
   *
   * 마감은 넓히기만 끊는다. 그런데 240분을 먹는 진짜 단계는 넓히기가 아니라 검색량 실측이었다 —
   * 샤드 회차는 검색광고 호출 간격이 3.6초(러너 4대가 계정 하나를 나눠 쓴다)라, 주제 하나가
   * 표본 4,000개를 재면 1,000요청 × 3.6초 = 60분이고 주제 6개가 한 줄에 서면 그 여섯 배다.
   * 09-08 에 유일하게 끝난 샤드(간격 900ms)도 213분 중 165분을 검색량 실측에 썼다.
   *
   * 그래서 마감과 별개로 하드 스톱을 둔다: 지나면 (1) 아직 실측을 시작 안 한 주제는 표본을
   * perTopic×5 로 줄이고 (2) 재는 중인 주제는 남은 묶음을 재지 않고 (3) 문서수도 조금만 더 잰다.
   * 잰 만큼으로 정렬·저장까지는 정상 경로로 간다 — 그래야 partial 이 아니라 완결본이 올라간다.
   * 표본이 줄면 그 회차 수확도 줄지만, 4시간 태우고 빈손보다 낫다. 잘라 낸 양은 로그에 남긴다.
   *
   * 기본 0 = 없음. 워크플로가 잡 제한(240분)에서 문서수·저장·업로드 여유를 뺀 값을 준다.
   */
  const hardStopMinutes = Number(arg('hardStopMinutes')) || 0;
  const hardStopAt = hardStopMinutes > 0 ? Date.now() + hardStopMinutes * 60_000 : Infinity;
  const pastHardStop = () => Date.now() >= hardStopAt;
  const hardStopCuts = [];
  /*
   * 검색광고 게이트는 러너 수만큼 넓힌다(2026-09-08 실측: 4러너 동시 호출로 429 폭주).
   * 계정 전체 초당 호출을 러너 하나일 때(220ms)로 되돌리는 값이다. --adGateMs 로 덮어쓸 수 있다.
   */
  const adGate = createInterval(Number(arg('adGateMs')) || 220 * Math.max(1, shards));
  const autoGate = createInterval(150);
  const docGate = createInterval(120);
  const trendGate = createInterval(150);
  console.log(`동시 처리: 주제 ${concurrency}개 (API 별 호출 간격은 공용으로 유지)`);

  /*
   * 씨앗 창고를 연다(2026-09-07). 주제별로 나뉘어 있지 않은 공용 밭이라, 회차마다
   * 정해진 몫(--dbSeeds, 기본 주제당 12개)을 떼어 각 주제 씨앗에 얹는다.
   * 회차 번호로 창을 밀기 때문에 회차를 거듭하면 85,534개를 전부 훑는다.
   *
   * 주제를 가리지 않고 뿌리는 이유: 창고 씨앗에는 주제 표가 없다. 억지로 분류하면
   * 그 분류가 틀렸을 때 조용히 밭이 비뚤어진다 — 어느 주제에서 나온 후보든
   * 뒤의 게이트(검색량·문서수·SERP)가 똑같이 판정하므로, 분류 없이 넓게 던지는 편이
   * 정직하고 결과도 같다. 주제 라벨은 발굴이 아니라 발행 단계에서 붙는다.
   */
  const seedDb = loadSeedDb();
  const dbSeedsPerTopic = Number(arg('dbSeeds')) || 12;
  /** 비즈니스·경제 창고 몫 배수 — 주제 순환 안에서 이 주제만 씨앗을 두 배로 판다. */
  const ECONOMY_SEED_MULTIPLIER = 2;
  if (seedDb) {
    const age = seedDbAgeDays(seedDb);
    const stale = typeof age === 'number' && age > 3;
    console.log(
      `씨앗 창고: ${seedDb.totalSeeds.toLocaleString('ko-KR')}개`
      + `${typeof age === 'number' ? ` · ${age.toFixed(1)}일 전` : ''}`
      + `${stale ? ' (오래됨 — build-seed-db.js 로 갱신하세요)' : ''}`
      + ` · 주제당 ${dbSeedsPerTopic}개 사용`,
    );
  } else {
    console.log('씨앗 창고 없음 — 기존 씨앗으로만 돕니다(node scripts/build-seed-db.js 로 만듭니다).');
  }

  /*
   * 부분 저장(2026-09-08 실측): 샤드 3 이 240분 상한에 걸려 취소되자, 결과를 끝에 한 번만 쓰던
   * 이 스크립트는 8주제 몫을 통째로 잃었다(업로드 스텝은 if: always() 라 파일만 있으면 살렸다).
   * 주제 하나가 끝날 때마다 같은 모양으로 저장해 두고 partial: true 를 붙인다. 최종 저장이
   * 덮어쓴다. 합치기(candidate-shards.js)는 partial 을 경고로 알린다.
   */
  const partialResults = [];
  const savePartial = () => {
    try {
      const partialByTopic = {};
      for (const r of partialResults) {
        if (r && r.measured && r.measured.length > 0) partialByTopic[r.topic] = r.measured;
      }
      fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
      fs.writeFileSync(path.resolve(outPath), JSON.stringify({
        generatedAt: new Date().toISOString(),
        partial: true,
        partialTopicsDone: partialResults.filter(Boolean).map((r) => r.topic),
        filters: { minWords, minVolume },
        starvedTopics: [...starvedTopics],
        report: partialResults.filter(Boolean).map((r) => r.report),
        topics: partialByTopic,
      }, null, 1), 'utf8');
    } catch (error) {
      console.log(`  !! 부분 저장 실패(계속) — ${String((error && error.message) || error).slice(0, 80)}`);
    }
  };

  const perTopicResults = await mapWithConcurrency(topics, concurrency, async (topic) => {
    const result = await (async () => {
    const coverage = BLOG_TOPIC_COVERAGE.find((e) => e.topic === topic);
    if (!coverage) { console.log(`  ?? ${topic} — 커버리지 표에 없음`); return null; }

    const started = Date.now();
    const incompleteLog = [];
    const decliningLog = [];
    const driftLog = [];
    /** BD 태우기 전에 무료로 걸러낸 것. 예산을 어디에 아꼈는지 남긴다. */
    const preScreened = [];
    /** 게이트 전부 통과했지만 정원(perTopic)에 밀린 것 — 스필오버로 추가 승격된다. */
    const overflow = [];
    /** 유통기한 며칠짜리 일정 조회. 자리가 비어 있어도 글이 바로 부패한다. */
    const ephemeralLog = [];
    /** 카드로 답이 나오는 검색어 — 날씨·프로필·주가·운세. 블로그 클릭이 없다(2026-09-08). */
    const answerCardLog = [];
    let expansionWarned = false;

    // Current source terms get measured before static expansion can consume the quota.
    // The same terms occupy existing sample slots below, so they are not queried twice.
    const currentForTopic = currentSeeds.filter(row => row.topic === topic)
      .filter(row => judgeCompleteness(row.keyword, coverage.seedIntents).complete)
      .filter(row => !judgeEphemeralKeyword(row.keyword).ephemeral && !judgeAnswerCardKeyword(row.keyword).answerCard)
      .slice(0, 12);
    const earlyVolumeResults = [];
    const earlyMeasured = new Set();
    if (currentForTopic.length && !pastHardStop()) {
      const { SEARCHAD_VOLUME_CHUNK_SIZE: chunkSize } = require('../src/utils/naver-searchad-api');
      for (let index = 0; index < currentForTopic.length; index += chunkSize) {
        if (pastHardStop() || !selectSearchAdAccountFromEnv(searchAd)) break;
        const keywords = currentForTopic.slice(index, index + chunkSize).map(row => row.keyword);
        try {
          earlyVolumeResults.push(...await getNaverSearchAdKeywordVolume(searchAd, keywords));
          for (const keyword of keywords) earlyMeasured.add(keyword.replace(/\s+/g, ''));
        } catch { /* Failed measurements remain unknown and may use the ordinary retry. */ }
      }
    }

    // ── 1) 확장 씨앗을 넓힌다 ──────────────────────────────────────────
    // 검색광고 연관어는 **공백을 지운 1어절**로만 온다("강아지사료"). 그래서
    // 연관어 자체는 롱테일이 될 수 없고, 다음 단계의 씨앗으로만 쓴다.
    /*
     * 계절 씨앗을 얹는다 — 이 달 기준 피크가 1~4개월 앞인 것만, 주제당 최대 10개.
     * 상시 씨앗과 같은 길을 탄다(연관어 200 → 자동완성 → 실측). 씨앗 하나가
     * 검색광고 1회 + 자동완성 수십 회를 부르므로 상한 없이 넣으면 회차가 늘어진다.
     */
    const seasonalSeeds = seasonalSeedsForTopic(topic, new Date(), { limit: 10 })
      .filter((term) => !coverage.seedTerms.includes(term));
    if (seasonalSeeds.length > 0) console.log(`  ${topic} 계절 씨앗 ${seasonalSeeds.length}개: ${seasonalSeeds.join(', ')}`);
    /*
     * 창고 몫. 주제마다 다른 구간을 파도록 회차 번호에 주제 순번을 더한다 —
     * 같은 회차에 여섯 주제가 동시에 도는데 전부 같은 씨앗을 받으면 헛일이다.
     */
    const topicIndex = topics.indexOf(topic);
    /*
     * 비즈니스·경제는 창고 몫을 두 배로(사장님 2026-09-29 "기존 발굴에서 비즈니스·경제 비중을
     * 늘려달라"). 실측(09-28 보드): 145행 중 경제 2행. 현재 이슈 씨앗을 얹는 것만으로는 그 주제의
     * 창고 구간이 넓어지지 않는다 — 씨앗 수 자체가 늘어야 후보 수가 는다. 다른 주제는 그대로.
     */
    const dbSeedsForTopic = topic === '비즈니스·경제' ? dbSeedsPerTopic * ECONOMY_SEED_MULTIPLIER : dbSeedsPerTopic;
    const pickOptions = {
      limit: dbSeedsForTopic,
      minVolume,
      topic, // 이 주제로 매핑된 업종 씨앗만 — 자동차에 페키니즈분양이 가지 않게
      exclude: [...coverage.seedTerms, ...seasonalSeeds],
      round: Number(`${new Date().getFullYear()}${String(new Date().getMonth() + 1).padStart(2, '0')}${String(new Date().getDate()).padStart(2, '0')}`) + topicIndex,
    };
    let dbSeeds = pickSeeds(seedDb, pickOptions);
    /*
     * 돈 되는 주제는 입찰가 순으로 고른다(2026-09-24 사장님 "돈 될 만한 황금키워드가 절대 아냐").
     * 검색량 순으로만 뽑아서 광고주가 몰리는 씨앗(보험 · 대출 · 세금 · 의료)이 몫에 못 들어왔다.
     * 창을 8배로 넓혀 파워링크 3위 입찰가를 재고, 비싼 씨앗부터 몫만큼 가져간다. 호출은 주제당 4회
     * (50개 × PC · 모바일)라 검색량 실측 수천 회에 비하면 티도 안 난다. 못 재면 예전 그대로 검색량 순이다.
     */
    if (isMoneyTopic(topic) && dbSeeds.length > 0) {
      const wide = pickSeeds(seedDb, { ...pickOptions, limit: dbSeedsForTopic * 8 });
      try {
        const bids = await getNaverSearchAdBidPairs(searchAd, wide);
        if (bids.size > 0) {
          dbSeeds = orderSeedsByBid(wide, bids).slice(0, dbSeedsForTopic);
          const priced = dbSeeds.slice(0, 6).map((seed) => {
            const value = bidValue(bids.get(bidKey(seed)));
            return value === null ? seed : `${seed}(${value.toLocaleString('ko-KR')}원)`;
          });
          console.log(`  ${topic} 창고 씨앗 입찰가 순(${wide.length}개 중 ${dbSeeds.length}개): ${priced.join(', ')}${dbSeeds.length > 6 ? ' …' : ''}`);
        }
      } catch (error) {
        console.log(`  !! ${topic} 창고 씨앗 입찰가 — ${String((error && error.message) || error).slice(0, 70)} (검색량 순으로 간다)`);
      }
    }
    if (dbSeeds.length > 0) console.log(`  ${topic} 창고 씨앗 ${dbSeeds.length}개: ${dbSeeds.slice(0, 6).join(', ')}${dbSeeds.length > 6 ? ' …' : ''}`);
    const baseSeeds = reserveCurrentSeeds(
      [...coverage.seedTerms, ...seasonalSeeds, ...dbSeeds], currentForTopic.map(row => row.keyword),
    );
    /*
     * 씨앗이 어느 갈래에서 왔는지 적어 둔다 (2026-09-12).
     *
     * 사장님: "그키워드중에 확장 및 연관키워드 위주로 알려줘야 메리트가있는거지".
     * 그런데 발행된 행에는 그게 씨앗 머리말인지 연관어에서 늘린 것인지가 **아예 없었다**
     * (실측: origin·isDerived·source 어느 필드도 없음). 앞세울 근거가 없었던 것이다.
     *
     *   coverage  상시 어휘(방법·후기) — 계절성 0. 머리 키워드가 나오는 자리다.
     *   seasonal  계절 씨앗 — 이 보드가 노리는 갈래.
     *   warehouse 창고(검색광고 업종·이벤트) 씨앗.
     *   related   검색광고 연관어에서 한 번 더 늘린 씨앗 — 가장 깊은 갈래다.
     */
    const seedKind = new Map();
    const currentBySeed = new Map(currentForTopic.map(row => [row.keyword,
      { url: row.sourceUrl, publishedAt: row.sourceAt, kind: row.kind, keyword: row.keyword,
        ...(row.sourceTitle ? { title: row.sourceTitle } : {}),
        ...(row.discoveryOnly ? { discoveryOnly: true } : {}), },
    ]));
    for (const term of coverage.seedTerms) seedKind.set(term, 'coverage');
    for (const term of seasonalSeeds) seedKind.set(term, 'seasonal');
    for (const term of dbSeeds) if (!seedKind.has(term)) seedKind.set(term, 'warehouse');
    for (const row of currentForTopic) seedKind.set(row.keyword, row.kind);
    const expansionSeeds = new Set(baseSeeds);
    for (const seed of baseSeeds) {
      try {
        const suggestions = await getNaverSearchAdKeywordSuggestions(searchAd, seed, 200);
        suggestions
          .filter((row) => Number(row.totalSearchVolume || 0) >= minVolume)
          .slice(0, secondarySeeds)
          .forEach((row) => {
            const keyword = String(row.keyword || '').trim();
            if (keyword && keyword.replace(/\s+/g, '').length <= 15) {
              expansionSeeds.add(keyword);
              // 연관어에서 온 씨앗 — 여기서 늘어난 말이 가장 깊은 확장이다.
              if (!seedKind.has(keyword)) {
                const currentSource = sourceForExpansion(currentBySeed.get(seed), keyword);
                seedKind.set(keyword, currentSource ? seedKind.get(seed) : 'related');
                if (currentSource) currentBySeed.set(keyword, currentSource);
              }
            }
          });
      } catch (error) {
        console.log(`  !! ${topic}/${seed} 연관어 — ${String(error.message).slice(0, 70)}`);
      }
      await adGate();
    }

    // ── 2) 자동완성으로 롱테일 문장을 받는다 ────────────────────────────
    // 자동완성은 사람이 실제로 치는 형태(띄어쓰기 포함)로 돌려준다.
    // 여기가 "어디에서도 찾기 힘든" 키워드가 나오는 유일한 지점이다.
    const phrases = new Map();
    const currentPhrases = currentForTopic.map(row => ({
      keyword: row.keyword, seed: row.keyword, seedKind: row.kind, expansionWords: 0,
      currentSource: currentBySeed.get(row.keyword) || null,
      longTail: wordCount(row.keyword) >= minWords,
      inRealtime: realtime.has(row.keyword.replace(/\s+/g, '')),
    }));
    for (const row of currentPhrases) phrases.set(row.keyword, row);
    /*
     * 자동완성 안의 연관어 폴백에서 **검색광고는 뺀다** (2026-09-15).
     *
     * 위 1단계에서 씨앗마다 검색광고 연관어를 이미 200개씩 받았다. 자동완성이 씨앗 하나마다
     * 그 폴백을 또 부르면 같은 창구를 수천 번 더 두드리는 것이고, 실측(09-14 샤드 로그)에서
     * 바로 그 호출이 검색광고 공유 대기열(호출 간격 3.6초 × 동시 주제 6 ≈ 21초)에 매달려
     * 회차를 죽였다. issue-context 가 같은 이유로
     * 이미 이 플래그를 쓴다. 다른 다섯 소스(다음·구글·스마트블록·AI 브리핑·관련 질문)는 그대로다.
     */
    const autocompleteConfig = { ...openApi, skipSearchAdRelated: true };
    let expansionSkipped = 0;
    for (const seed of expansionSeeds) {
      if (pastDeadline()) { expansionSkipped += 1; continue; }   // 마감 — 더 넓히지 않는다
      try {
        const expansions = await getNaverAutocompleteKeywords(seed, autocompleteConfig);
        for (const phrase of expansions) {
          const keyword = String(phrase || '').replace(/\s+/g, ' ').trim();
          if (!keyword || phrases.has(keyword)) continue;
          /*
           * 완결성 검사 — 여기서 조각을 버린다.
           *
           * 자동완성은 사람이 친 것을 그대로 주므로 검색어로는 전부 진짜다.
           * 그런데 '강아지 사료 대신', '고양이 화장실 삽' 같은 건 글 제목이 못 된다.
           * 검색량·문서수 어떤 숫자로도 안 갈리고, 실측 30건을 하나씩 읽고서야 보였다.
           */
          const completeness = judgeCompleteness(keyword, coverage.seedIntents);
          if (!completeness.complete) {
            incompleteLog.push(`${keyword} — ${completeness.reason}`);
            continue;
          }
          /*
           * 주제 이탈 검사.
           *
           * 자동완성은 몇 단계 확장되면 주제를 벗어난다. 실측에서
           * 씨앗 '예방접종 비용' 이 **반려동물** 주제에서 '풍진 예방접종 비용'
           * (사람 예방접종)을 물어왔고, '베게' 는 맞춤법 질문으로 샜다.
           *
           * 씨앗의 어절 중 최소 하나를 키워드가 그대로 갖고 있어야 한다.
           * 자동완성은 원래 씨앗을 앞에 두고 늘리므로, 이걸 못 지키면
           * 이미 다른 주제로 건너간 것이다.
           */
          // 규칙은 seed-drift.ts 가 단일 출처다(테스트가 실측 오염 사례를 고정한다).
          if (!sharesSeedToken(keyword, seed)) {
            driftLog.push(`${keyword} — 씨앗 '${seed}' 와 공유 어절 없음`);
            continue;
          }
          // 어절 수·실시간 여부로는 **거르지 않는다**. 라벨로만 남긴다 —
          // 롱테일만 값진 게 아니고, 실시간도 쓸 데가 있다.
          const currentSource = sourceForExpansion(currentBySeed.get(seed), keyword);
          const originKind = seedKind.get(seed) || 'coverage';
          phrases.set(keyword, {
            keyword,
            seed,
            /** 씨앗이 어느 갈래였나 — coverage/seasonal/warehouse/related. */
            seedKind: originKind.startsWith('current-') && !currentSource ? 'related' : originKind,
            currentSource,
            /**
             * 씨앗보다 몇 어절 늘었나. 0 이면 씨앗 그대로(머리 키워드),
             * 1 이상이면 자동완성이 붙인 확장이다. 화면이 '확장 위주'로 세울 근거다.
             */
            expansionWords: Math.max(0, wordCount(keyword) - wordCount(seed)),
            longTail: wordCount(keyword) >= minWords,
            inRealtime: realtime.has(keyword.replace(/\s+/g, '')),
          });
        }
      } catch (error) {
        /*
         * 씨앗 하나가 실패해도 주제 전체를 버리지 않는다.
         * 다만 **조용히 삼키지는 않는다** — 여기 catch 가 코드 오류(정의되지 않은
         * 변수 참조)를 먹어서 롱테일이 1,800건에서 8건으로 떨어진 걸 한참 뒤에 알았다.
         */
        if (!expansionWarned) {
          console.log(`  !! 자동완성 처리 실패 — ${String(error && error.message || error).slice(0, 120)}`);
          expansionWarned = true;
        }
      }
      await autoGate();
    }

    // ── 3) 롱테일 문장들의 검색량 실측 ──────────────────────────────────
    /*
     * 씨앗별로 돌아가며 표본을 뽑는다.
     *
     * 앞에서부터 자르면 첫 씨앗의 자동완성이 표본을 다 채운다. 완결성 규칙을
     * 블랙리스트로 바꾸면서 통과 문구가 144 → 1,800 으로 늘었더니, 96개 표본이
     * 전부 한 씨앗에서 나와 후보가 1건으로 떨어졌다. 씨앗을 5개 넣은 의미가
     * 사라지는 것은 앞서 한 번 겪은 문제다.
     */
    /*
     * 실용 말(정보 · 비교 · 거래)을 먼저, 남은 자리를 나머지로 — 둘 다 씨앗별로 돌아가며(2026-09-15 사장님 "실용 말을 먼저 재기").
     * 깔때기 실측: 실용 의도 말 6,623개 중 47%가 표본 상한 밖이라 검색량을 아예 안 쟀다. 표본 수와 관문은 그대로다(candidate-sample.ts).
     */
    /*
     * 검색량을 실측할 표본 수.
     *
     * 기본값이 perTopic 에 묶여 있었다. 그래서 씨앗을 205 → 275 로 늘렸을 때
     * 발굴 문장은 29,175개가 됐는데 실측한 것은 주제당 72개(전체의 7.9%)뿐이었고,
     * 늘린 씨앗이 결과를 못 바꿨다 — 씨앗을 늘릴수록 각 씨앗의 몫만 얇아진다.
     * 검색량 조회는 무료다(4개씩 묶어 보낸다). 표본은 따로 정한다.
     */
    const sampleCapArg = Number(arg('sampleCap')) || perTopic * 20;
    // 하드 스톱이 지난 뒤 실측을 시작하는 주제는 표본을 확 줄인다 — 3.6초씩 드는 줄에 새로 길게 서지 않는다
    const sampleCap = pastHardStop() ? Math.min(sampleCapArg, perTopic * 5) : sampleCapArg;
    if (sampleCap < sampleCapArg) hardStopCuts.push(`${topic}: 표본 ${sampleCapArg} → ${sampleCap}`);
    const sample = pickMeasureSample(phrases.values(), sampleCap);
    const phraseList = prioritizeCurrentSample(sample.rows, currentPhrases, sampleCap);
    const volumes = new Map();
    /*
     * CPC·광고 경쟁도는 같은 응답에 이미 실려 온다 — 예전엔 검색량만 꺼내고
     * 버렸다. 애드센스 레인 판정(platform-lane)이 CPC 실측을 근거로 쓰므로
     * 이제 보존한다. 추가 호출·쿼터 소모 없음.
     */
    const adSignals = new Map();
    function recordVolumeRows(rows) {
      for (const row of rows) {
        const total = exactMeasuredVolume(row);
        const compact = String(row.keyword).replace(/\s+/g, '');
        if (Number.isFinite(total) && total > 0) volumes.set(compact, total);
        const adMetric = value => Number.isFinite(Number(value)) && value !== null && value !== undefined ? Number(value) : null;
        const clkPc = adMetric(row.monthlyAvePcClkCnt);
        const clkMo = adMetric(row.monthlyAveMobileClkCnt);
        adSignals.set(compact, {
          cpc: Number.isFinite(Number(row.monthlyAveCpc)) && Number(row.monthlyAveCpc) > 0 ? Number(row.monthlyAveCpc) : null,
          competition: row.competition || null,
          adClicks: clkPc === null && clkMo === null ? null : (clkPc || 0) + (clkMo || 0),
          adCtrPc: adMetric(row.monthlyAvePcCtr), adCtrMobile: adMetric(row.monthlyAveMobileCtr),
          adDepth: adMetric(row.plAvgDepth),
        });
      }
    }
    recordVolumeRows(earlyVolumeResults);
    /*
     * 검색광고 검색량은 어댑터가 4개씩 한 요청으로 보낸다(SEARCHAD_VOLUME_CHUNK_SIZE). 여기서
     * 5개씩 묶어 넘기면 4+1 로 갈라져 요청이 두 배가 됐다(2026-09-15 실측) — 샤드 회차는
     * 요청마다 3.6초 대기열이라 실측 단계가 그만큼 길었다. 어댑터의 크기를 그대로 쓴다.
     */
    const { SEARCHAD_VOLUME_CHUNK_SIZE: volumeChunk } = require('../src/utils/naver-searchad-api');
    if (!(volumeChunk >= 1)) throw new Error('naver-searchad-api 가 SEARCHAD_VOLUME_CHUNK_SIZE 를 내보내지 않는다');
    let volumeCut = 0;
    let volumeCutByQuota = false;
    for (let i = 0; i < phraseList.length; i += volumeChunk) {
      if (pastHardStop()) { volumeCut = phraseList.length - i; break; }   // 하드 스톱 — 남은 묶음은 안 잰다(검색량 없는 문장은 아래에서 빠진다)
      /*
       * 러너 상한(LEWORD_SEARCHAD_SOFT_CEILING)에 닿았으면 여기서 멈춘다(2026-09-15). 어댑터도 상한에서
       * null 을 돌려주지만, 묶음마다 경고를 한 줄씩 찍어 남은 수천 묶음이 수천 줄이 된다. 한 번 보고 멈춘다.
       */
      if (!selectSearchAdAccountFromEnv(searchAd)) { volumeCut = phraseList.length - i; volumeCutByQuota = true; break; }
      const chunk = phraseList.slice(i, i + volumeChunk).map((row) => row.keyword)
        .filter(keyword => !earlyMeasured.has(keyword.replace(/\s+/g, '')));
      try {
        const rows = chunk.length ? await getNaverSearchAdKeywordVolume(searchAd, chunk) : [];
        recordVolumeRows(rows);
      } catch { /* 측정 실패분은 후보에서 빠진다 — 지어내지 않는다 */ }
    }

    /*
     * 씨앗당 상한을 둔다.
     *
     * 자동완성이 풍성한 씨앗 하나가 결과를 독식한다. 실측: 반려동물 10건 중
     * 8건이 '강아지 사료', 건강·의학은 10건 전부가 '허리 통증'에서 나왔다.
     * 씨앗을 5개 넣은 의미가 사라지고, 한 주제가 한 소재로만 채워진다.
     */
    const bySeed = new Map();
    /*
     * 앞줄에 서는 갈래: 현재 이슈(current-*)와 **계절 씨앗**. 09-28 판은 현재 이슈만 앞세워
     * 계절 갈래가 검색량 오름차순 꼬리로 밀렸다 — 이 보드가 노리는 시즌성 황금이 정원(perTopic × scanWidth)
     * 밖으로 나갈 수 있는 자리였다(사장님 2026-09-29 "시즌성이 중요하거든"). 둘은 같은 우선순위,
     * 그 안과 나머지는 예전대로 롱테일(검색량 낮은 순) 우선.
     */
    const frontLane = (row) => Number(String(row.seedKind).startsWith('current-') || row.seedKind === 'seasonal');
    const shortlist = phraseList
      .map((row) => ({ ...row, searchVolume: volumes.get(row.keyword.replace(/\s+/g, '')) ?? null }))
      .filter((row) => (row.searchVolume || 0) >= minVolume)
      .sort((a, b) => frontLane(b) - frontLane(a)
        || (a.searchVolume || 0) - (b.searchVolume || 0))
      .filter((row) => {
        const used = bySeed.get(row.seed) || 0;
        if (used >= perSeed) return false;
        bySeed.set(row.seed, used + 1);
        return true;
      })
      .slice(0, perTopic * scanWidth);

    // ── 4) 문서수 실측 → 비율로 자리 가능성 1차 판정 ────────────────────
    const measured = [];
    let docCut = 0;             // 하드 스톱 뒤 안 잰 후보 수
    let docScansAfterStop = 0;  // 하드 스톱 뒤에도 perTopic 개까지는 잰다 — 하나도 없이 끝내지 않으려고
    for (const row of shortlist) {
      /*
       * 필요한 만큼 찾으면 멈춘다 — 문서수 조회를 아끼기 위해서다.
       * 다만 원장을 뜰 때는 끝까지 잰다. 통과분만 보고 하한을 정하면
       * 잘라낸 쪽이 어디에 몰려 있는지 모른 채 고르게 된다.
       */
      if (measured.length >= perTopic && !measureLog) break;
      if (pastHardStop()) {
        if (docScansAfterStop >= perTopic) { docCut += 1; continue; }   // 하드 스톱 — 잰 것으로 간다
        docScansAfterStop += 1;
      }
      /*
       * 유통기한 컷 — 문서수 조회(쿼터) 전에 자른다.
       *
       * 8/14 회차 통과 35행 중 5행이 무대인사 일정·재방송 편성표·서버 점검류였다.
       * 씨앗은 정리했지만 자동완성이 같은 부류를 도로 만들어 온다('스파이더맨
       * 무대인사 일정'은 확장 산물이었다). 그래서 씨앗과 후보 양쪽에서 막는다.
       */
      const rot = judgeEphemeralKeyword(row.keyword);
      if (rot.ephemeral) {
        ephemeralLog.push(`${row.keyword} — ${rot.reason}`);
        continue;
      }
      /*
       * 카드 답 컷(2026-09-08, 사장님 "블로그로 날씨 같은 걸 찾아볼까?") — 문서수 조회 전에.
       *
       * 직전 보드 122행 중 30행이 'xx cc 날씨'·'송강 프로필' 류였다. 골프장 이름이
       * 씨앗으로 들어오면 자동완성이 '날씨'를 붙이고, 아무도 그 글을 안 쓰니 문서수가
       * 적어 황금 비율이 된다 — 자리가 빈 게 아니라 쓸 게 없는 것이다. 발행 게이트도
       * 같은 판정(board-dead-rows)을 하지만, 여기서 자르면 BD 크레딧을 안 태운다.
       */
      const card = judgeAnswerCardKeyword(row.keyword);
      if (card.answerCard) {
        answerCardLog.push(`${row.keyword} — ${card.reason}`);
        continue;
      }
      /*
       * 문서수는 broad 매치 실측만 싣는다. 참고용이고 여기서 거르지 않는다.
       *
       * 정확구문 문서수를 쓰려다 전량 측정 실패했다. measure-dc 의 exact-phrase
       * 모드는 API 로 증명할 수 없어 스크랩 경로를 타는데 그게 안 붙는다.
       * 그런데 애초에 그 일은 다음 단계인 Bright Data SERP 가 한다 —
       * **자리가 있느냐**는 검색결과 제목을 봐야 알 수 있고(정면 대응 몇 건),
       * broad 문서수로는 롱테일 문구의 자리를 판단할 수 없다.
       * 그래서 여기서 문서수로 거르면 자리 있는 후보까지 통째로 버린다.
       */
      let documentCount = null;
      try {
        documentCount = await getNaverBlogDocumentCount(row.keyword, { config: openApi });
      } catch {
        documentCount = null;
      }
      await docGate();
      if (documentCount !== null && !Number.isFinite(documentCount)) documentCount = null;

      /*
       * **Bright Data 를 태우기 전에 무료로 걸러낸다.**
       *
       * 문서수를 잴 때 상위 제목 10개가 같이 온다(display=10, 쿼터는 같다).
       * 거기서 이미 정면으로 다룬 글이 2건 이상이면 SERP 판정도 거의 확실히 탈락이다.
       * 실측(2026-08-12, 26건): 무료 판정이 BD 판정과 88% 일치했고, 어긋난 3건은
       * 전부 "무료는 통과·BD는 탈락" 방향이었다 — **좋은 것을 잘못 버리지는 않는다.**
       * 무료로 정면 2건 이상이라고 본 13건은 13건 모두 BD 에서도 탈락했다.
       *
       * 이게 왜 중요한가: 지난 회차는 107건을 태워 27건만 통과했다(25%). 예산 344 중
       * 214만 쓰고도 후보가 모자라 못 채웠다. 여기서 미리 버리면 같은 예산으로
       * **자리가 있을 만한 것만** 태울 수 있다.
       *
       * 제목을 못 받았으면(캐시 적중 등) 거르지 않는다 — 못 본 것을 나쁜 것으로 치지 않는다.
       */
      /*
       * 황금 비율(검색량 > 문서수)은 무료 선별을 **건너뛴다** — 사장님 최종 기준
       * (2026-08-12): "검색량이 문서수보다 높은 키워드들이야, 다 통과시켜서 보여줘."
       * 정면 글이 있어도 게이트가 golden-ratio 층으로 전부 통과시키므로, 여기서
       * 걸러 버리면 그 층에 도달할 후보가 없어진다.
       */
      const goldenRatio = documentCount !== null && Number(row.searchVolume) > documentCount;
      const freeTitles = takeRecentBlogTitles(row.keyword);
      if (!goldenRatio && Array.isArray(freeTitles) && freeTitles.length >= 5) {
        const facing = freeTitles.filter(
          (title) => titleCoverage(title, row.keyword) >= SERP_THRESHOLDS.exactCoverage,
        ).length;
        /*
         * 굶은 주제는 문턱을 올린다(2026-08-22). 이 문지기가 주제당 110건 중
         * 87건을 SERP 전에 잘라내고 있었고, 그게 건강·의학 2건의 실제 원인이다.
         * 자리 판정 자체는 그대로 SERP 가 한다 — 재 보지도 않고 버리는 것만 멈춘다.
         */
        const facingCut = starvedTopics.has(topic) ? starvedFacing : 2;
        if (facing >= facingCut) {
          preScreened.push(`${row.keyword} — 무료 판정 정면 ${facing}건`);
          continue;
        }
      }

      /*
       * 게이트 캘리브레이션용 원장. --measureLog 를 줄 때만 남긴다.
       *
       * 지금은 **통과한 것만** 저장돼서 떨어진 것이 어디에 몰려 있는지 볼 수가 없다.
       * 그래서 "비율 하한을 얼마로 둘 것인가" 를 느낌으로 정하게 된다.
       * 재 놓고 고르려면 탈락분의 분포가 있어야 한다. 문서수 조회는 이미 끝났으므로
       * 여기서 받아 적는 데 드는 추가 비용은 없다.
       */
      if (measureLog) {
        measureLog.push({
          topic,
          keyword: row.keyword,
          searchVolume: row.searchVolume ?? null,
          documentCount,
          ratio: documentCount ? (row.searchVolume || 0) / documentCount : null,
        });
      }

      /*
       * 문서수 상한 — 여기서 걸러야 BD 크레딧이 안 샌다.
       *
       * 상한이 없어서 dc 613,600(검색량의 4,720배)짜리가 후보로 올라왔다.
       * 그런 건 자리가 있을 수 없는데 SERP 를 태울 참이었다. 실측 30건 중
       * 18건이 dc 10만 이상이었다 — 그대로 돌렸으면 크레딧의 60%가 헛돈다.
       */
      if (documentCount !== null && documentCount > maxDocumentCount) continue;
      /*
       * 비율 컷(게이트가 단일 출처). 2026-08-11 에 다시 켰다 — 기본 1.
       *
       * 잠깐 껐던 근거는 "버린 롱테일 36건을 SERP 로 재보니 18건에 자리가 있더라"
       * 였는데, 그 실측이 무효였다. 자리를 잰 titleCoverage 가 붙여 쓴 검색어를
       * 전부 '정면 0건'으로 냈기 때문이다. 사장님 기준으로 돌아간다 —
       * 검색량이 높고 문서수가 적어야 황금키워드다.
       */
      // 문서수 0 은 무경쟁이 아니라 측정 실패다(게이트와 같은 판단).
      if (documentCount === 0) continue;
      if (documentCount === null && tooBigForVolume(row)) continue;
      if (documentCount !== null
        && (row.searchVolume || 0) / documentCount < minRatio) {
        continue;
      }
      /*
       * 유형 판정: 데이터랩 **12개월 월별** 실측 시계열.
       *
       * 30일 일별로 받으면 저볼륨 롱테일은 1~3포인트뿐이라(데이터랩이 검색 없는
       * 날을 통째로 뺀다) 전부 판정불가가 된다. 실측으로 확인했다.
       * 게다가 시즌성은 30일로는 원리상 판별이 불가능하다.
       */
      let trend = { type: 'unknown', label: '', evidence: '', monthsToPeak: null, timing: '' };
      /*
       * 이 숫자가 **언제쩍 결과인지**. 검색량은 지난 한 달의 총합이라 화면에서는
       * 정점이 1년 전인 키워드와 지금이 정점인 키워드가 똑같아 보인다.
       * 실측 시계열의 마지막 달과 정점 대비 비율을 같이 싣는다(단순 나눗셈).
       */
      let demandPoints = [];
      let recency = { asOf: null, latestVsPeakPct: null, monthsSincePeak: null, summary: '' };
      try {
        const analyzed = await analyzeDemandWithRecency(row.keyword, openApi);
        const shape = analyzed.shape;
        recency = analyzed.recency;
        demandPoints = analyzed.points || [];
        /*
         * monthsToPeak·timing 을 여기서 안 옮기면 계산해 놓고 버리는 것이다 —
         * 배치 로더(preemption-board-batch.js loadCandidates)가 읽을 원본이
         * 이 행뿐이라, 여기서 떨어뜨리면 보드의 시기 표시가 통째로 빈다.
         * 2026-08-14 회차 34행 전부 timing='' 이 그 결과였다.
         */
        trend = {
          type: shape.shape,
          label: shape.label,
          evidence: shape.evidence,
          monthsToPeak: Number.isFinite(shape.monthsToPeak) ? shape.monthsToPeak : null,
          timing: shape.timing || '',
        };
        /*
         * 식어가는 키워드는 자리가 있어도 내보내지 않는다.
         *
         * 여기까지는 유형을 **라벨로만** 붙이고 거르지 않았다. 그 결과 통과한 26건 중
         * 7건이 이미 꺾인 것이었다 — '브롤 스타즈 서버 점검 시간'은 월 검색량 120이
         * 멀쩡해 보이지만 실측 시계열은 서버 장애 한 번에 튄 스파이크 하나였고,
         * '냥코 계정 복구'는 정점이 25개월 전이다. 월 검색량은 지난 한 달의 총합이라
         * 방향이 안 보인다. 초보자가 이런 걸 받아 글을 쓰면 자리가 있어도 사람이 안 온다.
         *
         * 판정은 1년 전 같은 기간과 비교한다(keyword-demand-shape). 그래서 시즌성
         * 키워드가 비수기라는 이유로 하락으로 몰리지 않는다.
         */
        if (shape.shape === 'declining') {
          decliningLog.push(`${row.keyword} — ${shape.evidence}`);
          continue;
        }
      } catch (error) {
        // 조용히 삼키면 "왜 전부 미상인지"를 또 못 찾는다. 한 번만 찍는다.
        if (!trendWarned) {
          console.log(`  !! 유형 판정 실패 — ${String(error && error.message || error).slice(0, 120)}`);
          trendWarned = true;
        }
      }
      await trendGate();

      const signals = analyzeKeywordSignals(row.keyword);
      /*
       * 정원(perTopic)에 밀린 것도 버리지 않는다 — 여기 도달한 후보는 게이트를
       * **전부** 통과한 동급 품질이다. 2026-08-18 회차가 21행으로 끝난 뒤 부검:
       * 행수를 늘릴 가장 싼 공급이 바로 이 "정원 밀림"이었다. 스필오버로 모아
       * 회차 말미에 황금비 순으로 목표 행수까지 추가 승격한다(--targetTotal).
       */
      const candidateRow = {
        keyword: row.keyword,
        intent: signals.intent.intent,
        intentLabel: signals.intent.intentLabel,
        briefingRisk: signals.briefing.risk,
        briefingReason: signals.briefing.reason,
        regulatoryRisk: signals.regulatory.risk,
        regulatoryLabel: signals.regulatory.label,
        searchVolume: row.searchVolume,
        documentCount,
        // "200 or more" is an answer; a request that failed is not. The batch keeps the first as null and drops the second.
        ...(documentCount === null && isDocumentCountCapped(row.keyword) ? { documentCountCapped: true } : {}),
        seed: row.seed,
        // 확장·연관 여부 — 배치·발행이 이름 그대로 옮겨야 화면까지 간다(필드 복사 누락 사고 재발 방지).
        seedKind: row.seedKind || null,
        currentSource: row.currentSource || null,
        expansionWords: row.expansionWords ?? null,
        longTail: row.longTail,
        inRealtime: row.inRealtime,
        trendType: trend.type,
        trendShape: trend.type,
        trendLabel: trend.label,
        trendEvidence: trend.evidence,
        monthsToPeak: trend.monthsToPeak,
        timing: trend.timing,
        // 검색량 응답에 같이 온 실측 — 애드센스 레인 판정 재료. 없으면 null.
        cpc: adSignals.get(row.keyword.replace(/\s+/g, ''))?.cpc ?? null,
        adCompetition: adSignals.get(row.keyword.replace(/\s+/g, ''))?.competition ?? null,
        /*
         * 광고 클릭 실측(2026-09-08, 사장님 "광고 클릭률을 보는 게 중요하다"). 같은 응답에
         * 이미 오던 값이다. 배치·발행이 이름 그대로 복사해야 화면까지 간다 —
         * preemption-ad-signal-wiring.test.ts 가 네 곳을 대조한다(timing 필드 누락 사고 재발 방지).
         */
        adClicks: adSignals.get(row.keyword.replace(/\s+/g, ''))?.adClicks ?? null,
        adCtrPc: adSignals.get(row.keyword.replace(/\s+/g, ''))?.adCtrPc ?? null,
        adCtrMobile: adSignals.get(row.keyword.replace(/\s+/g, ''))?.adCtrMobile ?? null,
        adDepth: adSignals.get(row.keyword.replace(/\s+/g, ''))?.adDepth ?? null,
        // 언제 잰 값인지. 없으면 화면이 "언제쩍 숫자인지" 를 말할 수 없다.
        measuredAt: new Date().toISOString(),
        demandAsOf: recency.asOf,
        latestVsPeakPct: recency.latestVsPeakPct,
        monthsSincePeak: recency.monthsSincePeak,
        recencySummary: recency.summary,
        /*
         * 데이터랩 24개월 실측 시계열(2026-08-19). 재 놓고 버리던 것을 싣는다 —
         * 화면 '그래프보기'가 외부 링크 대신 이 실측을 그린다. 추가 호출 없음.
         */
        demandSeries: demandPoints.map((pt) => ({ period: pt.period, ratio: Math.round(pt.ratio * 10) / 10 })),
      };
      if (measured.length >= perTopic) {
        overflow.push({ ...candidateRow, topic });
        continue;
      }
      measured.push(candidateRow);
    }

    /*
     * 구매 검토형을 앞에, AI 브리핑에 잠식될 것을 뒤로 민다.
     * 가중치는 내부 정렬에만 쓰고 화면에 내보내지 않는다.
     */
    /*
     * 이 정렬이 **BD 예산을 누구에게 쓸지** 정한다. 키워드와 검색량을 같이 넘겨
     * 같은 의도 안에서는 틈새(긴 문구·작은 검색량)가 앞에 오게 한다.
     */
    measured.sort((a, b) => sortWeight(analyzeKeywordSignals(a.keyword), a.keyword, a.searchVolume)
      - sortWeight(analyzeKeywordSignals(b.keyword), b.keyword, b.searchVolume));
    const seconds = Math.round((Date.now() - started) / 1000);
    if (expansionSkipped > 0) {
      deadlineCuts.push(`${topic}: 확장 씨앗 ${expansionSkipped}/${expansionSeeds.size}개 안 넓힘`);
      console.log(`  ⏱ ${topic} — 마감(${deadlineMinutes}분) 지나 확장 씨앗 ${expansionSkipped}/${expansionSeeds.size}개는 안 넓혔다. 모은 것으로 실측·저장한다.`);
    }
    if (volumeCut > 0 || docCut > 0) {
      const cutBy = volumeCutByQuota ? '검색광고 러너 상한 도달' : `하드 스톱(${hardStopMinutes}분) 지남`;
      hardStopCuts.push(`${topic}: 검색량 ${volumeCut}문장 · 문서수 ${docCut}후보 안 잼(${cutBy})`);
      console.log(`  ⏱ ${topic} — ${cutBy} — 검색량 ${volumeCut}문장 · 문서수 ${docCut}후보는 안 쟀다. 잰 것으로 정렬·저장한다.`);
    }
    console.log(
      `  ${measured.length > 0 ? 'OK' : '00'} ${topic.padEnd(15)}`
      + ` 씨앗 ${String(expansionSeeds.size).padStart(3)} → 완결 ${String(phrases.size).padStart(4)}(조각 ${incompleteLog.length}·이탈 ${driftLog.length} 제외)`
      + ` → 수요통과 ${String(shortlist.length).padStart(3)}(식음 ${decliningLog.length}·부패 ${ephemeralLog.length}·카드 ${answerCardLog.length} 제외) → 무료선별 ${String(preScreened.length).padStart(3)} 제외 → 후보 ${String(measured.length).padStart(3)}건  ${seconds}초`,
    );
    return {
      topic,
      measured,
      overflow,
      report: {
      topic, seeds: expansionSeeds.size, phrases: phrases.size,
      incomplete: incompleteLog.length, drift: driftLog.length, shortlist: shortlist.length,
      declining: decliningLog.length, decliningSamples: decliningLog.slice(0, 5),
      ephemeral: ephemeralLog.length, ephemeralSamples: ephemeralLog.slice(0, 5),
      answerCard: answerCardLog.length, answerCardSamples: answerCardLog.slice(0, 5),
      driftSamples: driftLog.slice(0, 5),
      rows: measured.length, seconds,
      // 실용 말(정보 · 비교 · 거래) 몇 개를 표본에 넣었나 — 실용 말 먼저 재기(2026-09-15)의 효과를 회차마다 센다.
      practicalPhrases: sample.practicalTotal, practicalSampled: sample.practicalSampled,
      incompleteSamples: incompleteLog.slice(0, 8),
      },
    };
    })();
    if (result) { partialResults.push(result); savePartial(); }
    return result;
  }, (error, topic) => {
    // 주제 하나가 죽어도 회차를 버리지 않는다 — 예전 루프도 그렇게 돌았다.
    console.log(`  !! ${topic} — ${String(error && error.message || error).slice(0, 90)}`);
  });
  if (deadlineCuts.length > 0) {
    // 잘라 낸 것을 숨기지 않는다. 다음 회차에 상한을 조정할 근거가 이 줄이다.
    console.log(`  ⏱ 마감 ${deadlineMinutes}분에 걸려 덜 넓힌 주제 ${deadlineCuts.length}개 — ${deadlineCuts.join(' · ')}`);
  }
  if (hardStopCuts.length > 0) {
    console.log(`  ⏱ 하드 스톱 ${hardStopMinutes}분에 걸려 덜 잰 주제 ${hardStopCuts.length}개 — ${hardStopCuts.join(' · ')}`);
  }

  /*
   * 결과는 **주제 입력 순서 그대로** 담는다.
   * 콜백 안에서 byTopic 에 바로 쓰면 키 순서가 완료 순이 되어, 회차마다 순서가
   * 바뀌고 다음 단계(예산 배분)가 다른 결과를 낸다.
   */
  const spillover = [];
  for (const result of perTopicResults) {
    if (!result) continue;
    if (result.measured.length > 0) byTopic[result.topic] = result.measured;
    if (Array.isArray(result.overflow) && result.overflow.length > 0) spillover.push(...result.overflow);
    report.push(result.report);
  }

  /*
   * 스필오버 추가 승격 — "탈락한 것 중 승격될 뻔한 걸 순위별로" (사장님 지시).
   *
   * 여기 담긴 것은 게이트(문서수·비율·수요 유형·무료선별)를 전부 통과하고도
   * 주제당 정원에 밀려 떨어진 동급 품질이다. 황금비(검색량/문서수) 내림차순으로
   * 목표 행수까지 채운다. 자리의 최종 판정은 여전히 다음 단계 BD SERP 가 하고,
   * BD 예산 거버너가 앞순위부터 태우다 한도에서 멈추므로 후보가 많아도 안전하다.
   */
  const targetTotal = Number(arg('targetTotal')) || 0;
  let baseTotal = Object.values(byTopic).reduce((sum, rows) => sum + rows.length, 0);
  if (targetTotal > baseTotal && spillover.length > 0) {
    const ratioOf = (c) => (c.documentCount ? (c.searchVolume || 0) / c.documentCount : 0);
    const ranked = [...spillover].sort((a, b) => ratioOf(b) - ratioOf(a));
    let added = 0;
    for (const cand of ranked) {
      if (baseTotal >= targetTotal) break;
      const { topic, ...row } = cand;
      if (!byTopic[topic]) byTopic[topic] = [];
      byTopic[topic].push(row);
      baseTotal += 1;
      added += 1;
    }
    console.log(`스필오버 추가 승격: 정원 밀림 ${spillover.length}건 중 ${added}건 (황금비 순, 목표 ${targetTotal}행)`);
  } else if (spillover.length > 0) {
    console.log(`스필오버 대기: 정원 밀림 ${spillover.length}건 (targetTotal 미설정 또는 이미 충족)`);
  }

  /*
   * 승격 큐 — 직전 발행 보드의 실측 풀·서브를 후보로 되먹인다(폐순환).
   *
   * 보강 단계가 행마다 연관 키워드 ~12개의 검색량(일부 문서수까지)을 이미 재
   * 놓는다. 승자의 인접 지대는 저경쟁일 확률이 높은데 그 실측 자산이 회차마다
   * 버려지고 있었다. 추출은 pool-promotion.ts(순수·테스트됨)가 하고, 여기서는
   * 기존 후보와 **똑같은 게이트**(문서수 상한·비율·황금비 예외·무료선별·수요
   * 유형)를 태운다 — 승격이라고 봐주지 않는다. 실패해도 회차는 죽지 않는다.
   */
  const boardArg = arg('board');
  const promotedPerTopic = Number(arg('promotedPerTopic')) || 8;
  if (boardArg) {
    try {
      // 위 굶은 주제 판정에서 이미 받아 놨으면 다시 받지 않는다.
      const boardJson = boardCached || await loadBoardForPromotion(boardArg);
      const { extractPromotableSeeds } = require('../src/utils/pool-promotion');
      const existing = new Set(
        Object.values(byTopic).flat().map((c) => String(c.keyword).replace(/\s+/g, '').toLowerCase()),
      );
      const rawSeeds = extractPromotableSeeds(boardJson)
        .filter((s) => !existing.has(s.keyword.replace(/\s+/g, '').toLowerCase()));
      // 검색량은 보드에 실린 실측값을 그대로 쓴다 — 없는 것은 태우지 않는다(호출 절약).
      const withSv = rawSeeds.filter((s) => (s.searchVolume || 0) >= minVolume);
      const rankOf = (s) => (s.documentCount ? (s.searchVolume || 0) / s.documentCount : (s.searchVolume || 0) / 100000);
      withSv.sort((a, b) => rankOf(b) - rankOf(a));

      const promotedByTopic = {};
      const promotedRows = [];
      const promoScreened = [];
      const promoDeclining = [];
      const promoCard = [];
      await mapWithConcurrency(withSv, concurrency, async (seedRow) => {
        if ((promotedByTopic[seedRow.topic] || 0) >= promotedPerTopic) return;
        // 카드 답 검색어는 승격하지 않는다 — 본 발굴과 같은 컷(무료, 문서수 조회 전).
        const card = judgeAnswerCardKeyword(seedRow.keyword);
        if (card.answerCard) {
          promoCard.push(`${seedRow.keyword} — ${card.reason}`);
          return;
        }
        let documentCount = null;
        try {
          documentCount = await getNaverBlogDocumentCount(seedRow.keyword, { config: openApi });
        } catch {
          documentCount = null;
        }
        await docGate();
        if (documentCount !== null && !Number.isFinite(documentCount)) documentCount = null;
        if (documentCount !== null && documentCount > maxDocumentCount) return;
        if (documentCount === 0) return;
        if (documentCount === null && tooBigForVolume(seedRow)) return;
        if (documentCount !== null && (seedRow.searchVolume || 0) / documentCount < minRatio) return;

        const goldenRatio = documentCount !== null && (seedRow.searchVolume || 0) > documentCount;
        const freeTitles = takeRecentBlogTitles(seedRow.keyword);
        if (!goldenRatio && Array.isArray(freeTitles) && freeTitles.length >= 5) {
          const facing = freeTitles.filter(
            (title) => titleCoverage(title, seedRow.keyword) >= SERP_THRESHOLDS.exactCoverage,
          ).length;
          if (facing >= 2) {
            promoScreened.push(`${seedRow.keyword} — 무료 판정 정면 ${facing}건`);
            return;
          }
        }

        let trend = { type: 'unknown', label: '', evidence: '', monthsToPeak: null, timing: '' };
        let demandPoints = [];
          let recency = { asOf: null, latestVsPeakPct: null, monthsSincePeak: null, summary: '' };
        try {
          const analyzed = await analyzeDemandWithRecency(seedRow.keyword, openApi);
          recency = analyzed.recency;
          demandPoints = analyzed.points || [];
          const shape = analyzed.shape;
          trend = {
            type: shape.shape,
            label: shape.label,
            evidence: shape.evidence,
            monthsToPeak: Number.isFinite(shape.monthsToPeak) ? shape.monthsToPeak : null,
            timing: shape.timing || '',
          };
          if (shape.shape === 'declining') {
            promoDeclining.push(`${seedRow.keyword} — ${shape.evidence}`);
            return;
          }
        } catch {
          // 유형 미상은 라벨만 비운다 — 승격 자체를 막지 않는다(본 발굴과 동일).
        }
        await trendGate();

        if ((promotedByTopic[seedRow.topic] || 0) >= promotedPerTopic) return;
        promotedByTopic[seedRow.topic] = (promotedByTopic[seedRow.topic] || 0) + 1;
        const signals = analyzeKeywordSignals(seedRow.keyword);
        promotedRows.push({
          topic: seedRow.topic,
          row: {
            keyword: seedRow.keyword,
            intent: signals.intent.intent,
            intentLabel: signals.intent.intentLabel,
            briefingRisk: signals.briefing.risk,
            briefingReason: signals.briefing.reason,
            regulatoryRisk: signals.regulatory.risk,
            regulatoryLabel: signals.regulatory.label,
            searchVolume: seedRow.searchVolume,
            documentCount,
            // "200 or more" is an answer; a request that failed is not. The batch keeps the first as null and drops the second.
            ...(documentCount === null && isDocumentCountCapped(seedRow.keyword) ? { documentCountCapped: true } : {}),
            seed: `승격:${seedRow.fromKeyword}`,
            longTail: seedRow.keyword.split(/\s+/).filter(Boolean).length >= minWords,
            inRealtime: false,
            promoted: true,
            trendType: trend.type,
            trendShape: trend.type,
            trendLabel: trend.label,
            trendEvidence: trend.evidence,
            monthsToPeak: trend.monthsToPeak,
            timing: trend.timing,
            cpc: null,
            adCompetition: null,
            measuredAt: new Date().toISOString(),
            demandAsOf: recency.asOf,
            latestVsPeakPct: recency.latestVsPeakPct,
            monthsSincePeak: recency.monthsSincePeak,
            recencySummary: recency.summary,
            demandSeries: demandPoints.map((pt) => ({ period: pt.period, ratio: Math.round(pt.ratio * 10) / 10 })),
          },
        });
      }, (error, seedRow) => {
        console.log(`  !! 승격 실측 실패 ${seedRow && seedRow.keyword} — ${String(error && error.message || error).slice(0, 80)}`);
      });

      for (const p of promotedRows) {
        if (!byTopic[p.topic]) byTopic[p.topic] = [];
        byTopic[p.topic].push(p.row);
      }
      console.log(
        `승격 큐: 풀·서브 ${rawSeeds.length} → 검색량 확보 ${withSv.length}`
        + ` → 승격 ${promotedRows.length}건 (무료선별 ${promoScreened.length}·식음 ${promoDeclining.length}·카드 ${promoCard.length} 제외, 주제당 ≤${promotedPerTopic})`,
      );
    } catch (error) {
      console.log(`승격 큐 건너뜀 — ${String(error && error.message || error).slice(0, 90)}`);
    }
  }

  const total = Object.values(byTopic).reduce((sum, rows) => sum + rows.length, 0);
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(path.resolve(outPath), JSON.stringify({
    generatedAt: new Date().toISOString(),
    filters: { minWords, minVolume },
    /*
     * 굶은 주제를 다음 단계로 넘긴다(2026-08-22). 트림이 주제당 상한으로
     * 자를 때 이 주제들만 예외를 줘야, 여기서 어렵게 살려 낸 후보가 바로
     * 다음 줄에서 다시 잘려 나가지 않는다.
     */
    starvedTopics: [...starvedTopics],
    report,
    topics: byTopic,
  }, null, 1), 'utf8');

  if (measureLog) {
    fs.mkdirSync(path.dirname(path.resolve(measureLogPath)), { recursive: true });
    fs.writeFileSync(path.resolve(measureLogPath), JSON.stringify({
      generatedAt: new Date().toISOString(),
      note: '문서수까지 실측한 전량(탈락분 포함). 게이트 하한을 숫자로 고르기 위한 원장이다.',
      thresholdsAtRun: { minVolume, minRatio, maxDocumentCount },
      rows: measureLog,
    }, null, 1), 'utf8');
    console.log(`실측 원장 ${measureLog.length}건 → ${measureLogPath}`);
  }

  console.log('-'.repeat(76));
  console.log(`후보 ${total}건 / 주제 ${Object.keys(byTopic).length}종 → ${outPath}`);
  const all = Object.values(byTopic).flat();
  if (all.length > 0) {
    const byType = {};
    all.forEach((r) => { byType[r.trendType || 'unknown'] = (byType[r.trendType || 'unknown'] || 0) + 1; });
    console.log('유형 분포: ' + Object.entries(byType).map(([t, n]) => `${t} ${n}`).join(' · '));
    console.log(`롱테일 ${all.filter((r) => r.longTail).length}건 · 실시간 노출 중 ${all.filter((r) => r.inRealtime).length}건`);
    const byIntent = {};
    all.forEach((r) => { byIntent[r.intentLabel || '?'] = (byIntent[r.intentLabel || '?'] || 0) + 1; });
    console.log('검색 의도: ' + Object.entries(byIntent).map(([k, n]) => `${k} ${n}`).join(' · '));
    const risky = all.filter((r) => r.briefingRisk === 'high').length;
    const reg = all.filter((r) => r.regulatoryRisk).length;
    console.log(`AI 잠식 위험 높음 ${risky}건 · 규제 주의 ${reg}건`);
  }
  const empty = report.filter((r) => r.rows === 0);
  if (empty.length > 0) {
    console.log(`후보 0건 주제 ${empty.length}종: ${empty.map((r) => r.topic).join(', ')}`);
    console.log('  → 씨앗어를 늘리거나 --minVolume/--minRatio 를 낮춰야 한다. 이 주제는 화면이 빈다.');
  }
}

main().catch((e) => { console.error('실패:', e.message); process.exit(1); });
