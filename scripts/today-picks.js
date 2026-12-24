#!/usr/bin/env node
/**
 * 오늘의 주제별 네이버 추천키워드 — 사이트의 실검 틈새와 키워드 분석 사이 서브탭(2026-09-08).
 *
 * 창고(data/seed-db.json: 검색량·광고 실측)에서 주제별 검색량 상위 후보를 넓게 뽑아 블로그 문서수를
 * 오픈 API로 실측하고(무료), 보드와 같은 황금비(검색량 ÷ 문서수)로 줄을 세운다.
 * 신규 황금을 먼저 발굴하고, 부족하면 최근 7일 추천을 다시 실측해 황금부터 보충한다.
 * 일반 100개가 차도 후보 예산 안에서 황금 탐색을 계속한다. 재추천에는 이전 날짜를 남긴다.
 * 계절 씨앗(month:M) 중 이번 달·다음 달 피크인 것은 seasonPeakMonth 로 표시한다.
 * 같은 등급·신규 여부 안에서 실생활 문제, 이번 달·다음 달 시기와 월간 검색량 변화를 함께 본다.
 * 같은 우선순위 안에서 시즌 앞 오름세와 입찰가 등 기존 순서를 사용한다.
 * 자리(SERP)는 재지 않는다 — 그건 선점 회차가 브라이트데이터로 잰다. 그래서 파일에 그렇게 적는다.
 * 카드 답 검색어(날씨·프로필·시세)와 유통기한 짧은 말은 보드와 같은 가드로 뺀다.
 *
 * 실측·단순 산술만 싣는다. 추정치는 없다.
 *
 * 쓰기:
 *   node scripts/today-picks.js --out=today-picks.json                      # data/seed-db.json 을 읽는다
 *   node scripts/today-picks.js --perTopic=120 --minRatio=1
 *   node scripts/today-picks.js --resume=이전결과.json --perTopic=800   # 같은 회차의 검증된 신규 황금 100개가 찬 주제는 재사용한다
 *   node scripts/today-picks.js --carry=직전판.json --goldenBoard=preemption-board.json   # 직전 판·선점 보드 황금을 먼저 잰다
 *   node scripts/today-picks.js --volumeHistory=data/seed-volume-history.json            # 시즌 씨앗의 12일 오름세 이력(없어도 된다)
 */
require('ts-node/register/transpile-only');
require('./load-project-env').loadProjectEnv();

const fs = require('fs');
const path = require('path');

const arg = (name) => {
  const found = process.argv.find((a) => a.startsWith(`--${name}=`));
  return found ? found.slice(name.length + 3) : '';
};

const { topicOfSeed } = require('../src/utils/seed-db');
const { NAVER_BLOG_TOPICS } = require('../src/utils/naver-blog-topics');
const { coverageForTopic } = require('../src/utils/blog-topic-coverage');
const { judgeAnswerCardKeyword, judgeEphemeralKeyword, listedNamesFromSeeds, isListedName } = require('../src/utils/preemption-supply-guards');
const { getNaverBlogDocumentCount } = require('../src/utils/naver-blog-api');
const { getNaverSearchAdBidPairs, getNaverSearchAdKeywordSuggestions } = require('../src/utils/naver-searchad-api');
const { expansionSeeds, relatedCandidates } = require('./today-picks-expand');
const { inventoryFromJson, inventoryToJson, inventoryGoldenRows, remember } = require('./today-picks-inventory');
// 행마다 연관 황금 · 초황금 표시(2026-10-20 사장님 "드롭다운 펼치면 연관 황금키워드도 · 초황금이면 초황금이라고").
const { attachRelated, markUltra } = require('./today-picks-related');
const { isGoldenSss } = require('../src/utils/grade');
const { bidKey, moneyBidOf, orderGoldenByMoney } = require('../src/utils/money-keywords');
const { EnvironmentManager } = require('../src/utils/environment-manager');
const { roundAt, cachedMeasurement, canPublish, describeChanges } = require('./today-picks-rounds');
const { createTimeBudget } = require('./today-picks-budget');
const { WINDOW_DAYS, normalizeKeyword, selectionHistory, updateHistory, candidatePools, priorGoldenRows, completeRound, blockedKeywords, archivedGoldenRows } = require('./today-picks-selection');
// 니치 우선(2026-11-15 사장님 "대형키워드가 많네. 니치키워드를 기본으로") — 기준 숫자·등급 정의는 today-picks-niche.js.
const { nicheBandFirst, selectNicheFirst, countFront, tierSummary, nichePolicy } = require('./today-picks-niche');
const { upcomingMonths, seasonPeak, createRanker } = require('./today-picks-rising');
const { parseHistory } = require('./today-picks-volume-history');
const { createReaderPlan, routeTopic } = require('./today-picks-reader');

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function main() {
  const warehousePath = path.resolve(arg('warehouse') || path.join(__dirname, '..', 'data', 'seed-db.json'));
  const outPath = path.resolve(arg('out') || 'today-picks.json');
  const perTopic = Number(arg('perTopic')) || 120;
  const keep = Number(arg('keep')) || 100;
  const cacheOnly = arg('cacheOnly') === 'true';
  if (!Number.isInteger(keep) || keep < 1 || keep > 100 || !Number.isInteger(perTopic) || perTopic < keep || perTopic > 1000) throw new Error('keep는 1~100, perTopic은 keep 이상 1000 이하 정수여야 합니다.');
  const gapMs = Number(arg('gapMs')) || 120;
  const minRatio = Number(arg('minRatio')) || 1;
  // 연관어 확장(2026-10-11) — 주제당 씨앗 수 · 문서 수를 잴 연관어 상한. 0 이면 끈다(워크플로가 켠다).
  const expandSeedCount = Math.max(0, Number(arg('expandSeeds')) || 0);
  const expandMeasure = Math.max(0, Number(arg('expandMeasure')) || 60);
  const months = upcomingMonths();
  // --resume: 이전 결과에서 황금 keep 개가 찬 주제는 그대로 옮기고, 얇은 주제만 다시(더 넓게) 잰다.
  const resumePath = arg('resume') ? path.resolve(arg('resume')) : '';
  const resumed = resumePath && fs.existsSync(resumePath) ? JSON.parse(fs.readFileSync(resumePath, 'utf8')) : null;
  const resumedTopics = new Map((resumed && Array.isArray(resumed.topics) ? resumed.topics : []).map((t) => [t.topic, t]));

  /*
   * --carry: 사이트에 실려 있는 직전 판과 그 안의 최근 7일 추천 이력.
   *
   * 왜(사장님 2026-09-10 "오늘의 네이버 추천키워드 갱신 제대로 안 됩니다"):
   * 뽑는 방식이 완전히 결정적이다 — 주제별 검색량 상위 perTopic 개를 훑다가 황금 keep 개가 차면 멈춘다.
   * 창고가 같으면 같은 후보를 같은 순서로 훑으니 답도 같다. 실측: 9/10 판이 9/9 판과 320개 중 319개 일치.
   * 직전 판만 제외하면 A→B→A가 반복된다. 공개 JSON에 7일 이력을 보존해 최근 추천을 후순위로 보낸다.
   *
   * 비우지는 않는다 — 뺐더니 그 주제가 텅 비면 뺀 것을 도로 쓴다(아래 backfill).
   * 빈 표보다는 어제와 겹치더라도 쓸 만한 표가 낫다.
   */
  const carryPath = arg('carry') ? path.resolve(arg('carry')) : '';
  let carried = null;
  try { carried = carryPath && fs.existsSync(carryPath) ? JSON.parse(fs.readFileSync(carryPath, 'utf8')) : null; } catch { carried = null; }
  // --goldenBoard: 선점 보드(preemption-board.json). BD 로 자리까지 잰 황금(비율 1+)이 96행인데 이 표엔 없었다(2026-09-29).
  const goldenBoardPath = arg('goldenBoard') ? path.resolve(arg('goldenBoard')) : '';
  let goldenBoard = null;
  try { goldenBoard = goldenBoardPath && fs.existsSync(goldenBoardPath) ? JSON.parse(fs.readFileSync(goldenBoardPath, 'utf8')) : null; } catch { goldenBoard = null; }
  const startedAt = new Date().toISOString();
  const round = roundAt(Date.parse(startedAt));
  if (!arg('topics') && arg('respectDone') === 'true' && completeRound(carried, round.id, keep)) {
    console.log(`${round.label} 회차가 이미 발행되어 재측정하지 않습니다.`);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(carried, null, 1), 'utf8');
    return;
  }
  // Measurements retain their actual timestamps across rounds. The cache contains no credentials.
  const cachePath = arg('measurementCache') ? path.resolve(arg('measurementCache')) : '';
  let measurements = {};
  try { measurements = cachePath && fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, 'utf8')) : {}; } catch { measurements = {}; }
  if (!measurements || typeof measurements !== 'object' || Array.isArray(measurements)) measurements = {};
  measurements = Object.fromEntries(Object.entries(measurements).filter(([, entry]) => cachedMeasurement(entry)));
  const flat = normalizeKeyword;
  // 재추천 표시 · 신규 우선은 어제 이전에 실린 말만 센다 — 오늘 앞 회차 말은 같은 날 이어 싣기라 재추천이 아니다
  // (2026-10-13 저녁 판: 재추천 262개가 전부 그날 아침 회차 말이었다)
  const todayKst = new Date(Date.parse(startedAt) + 9 * 3600000).toISOString().slice(0, 10);
  let history = selectionHistory([carried], Date.parse(startedAt));
  // 최근 추천은 신규 탐색에서 제외하고, --fresh가 아니면 마지막 단계에서 재측정한다.
  const fresh = arg('fresh') === 'true';
  const blocked = blockedKeywords(carried, startedAt, { fresh });
  const isOpen = (keyword) => !blocked.has(flat(keyword));
  console.log(`신규 황금 우선 — 최근 7일 추천 ${blocked.size.toLocaleString('ko-KR')}개는 신규 탐색 후 재측정해 보충${fresh ? '하지 않는다 (새 키워드로 다시 올리기)' : '한다'}`);
  /*
   * --archive: 날짜별 보관함(today-picks-archive.js) — 7일 안 지난 판들. 그제 이전 황금을 다시 잰다(2026-10-11 사장님
   * "황금키워드는 하나도 안 보이네" → "어제만 피하고 그제 황금은 다시"). 어제 판도 읽히지만 blocked 가 거른다.
   */
  const archiveDir = arg('archive') ? path.resolve(arg('archive')) : '';
  const archivedBoards = [];
  if (archiveDir) {
    const dayOf = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
    const today = dayOf(Date.parse(startedAt));
    const oldest = dayOf(Date.parse(startedAt) - 7 * 86400000);
    try {
      for (const file of fs.readdirSync(archiveDir)) {
        const m = /^(\d{4}-\d{2}-\d{2})\.json$/.exec(file);
        if (!m || m[1] < oldest || m[1] >= today) continue;
        try { archivedBoards.push(JSON.parse(fs.readFileSync(path.join(archiveDir, file), 'utf8'))); } catch { /* 깨진 보관본은 건너뛴다 */ }
      }
    } catch { /* 보관함이 없으면 직전 판 · 선점 보드만 */ }
    console.log(`보관함 — 지난 판 ${archivedBoards.length}개의 황금을 보충 후보로 보관한다`);
  }
  history = selectionHistory([carried,...archivedBoards],Date.parse(startedAt));
  for(const key of history.keys()) blocked.add(key);
  /*
   * --inventory: 황금 재고(today-picks-inventory.js) — 문서 수 실측 14일 기억. 2026-10-11 사장님 "황금이 많아야 돼".
   * 재고의 황금(어제 실린 말 제외)을 선측정 후보에 합치고, 이번 회차에 잰 것은 모두 재고에 남긴다(창고 훑기는 today-picks-sweep.js).
   */
  const inventoryPath = arg('inventory') ? path.resolve(arg('inventory')) : '';
  let inventory = new Map();
  if (inventoryPath) {
    try { inventory = inventoryFromJson(fs.existsSync(inventoryPath) ? JSON.parse(fs.readFileSync(inventoryPath, 'utf8')) : {}); } catch { inventory = new Map(); }
    console.log(`황금 재고 — 실측 ${inventory.size.toLocaleString('ko-KR')}개를 기억하고 있다`);
  }
  let currentTopic = '';

  const manager = typeof EnvironmentManager.getInstance === 'function' ? EnvironmentManager.getInstance() : new EnvironmentManager();
  const cfg = manager.getConfig();
  const openApi = { clientId: cfg.naverClientId, clientSecret: cfg.naverClientSecret };
  if (!openApi.clientId || !openApi.clientSecret) {
    console.error('네이버 오픈 API 자격증명이 필요합니다(문서수 실측).');
    process.exit(2);
  }
  /*
   * 입찰가(파워링크 3위) — 황금 안에서 돈 되는 순으로 세운다(2026-09-24 사장님 "돈 될 만한 황금키워드").
   * 키가 없으면 재지 않고 예전처럼 황금비 순이다. 보여 줄 행만 재서 주제당 2콜(PC · 모바일)이다.
   */
  const searchAd = {
    accessLicense: cfg.naverSearchAdAccessLicense || process.env.NAVER_SEARCH_AD_ACCESS_LICENSE || '',
    secretKey: cfg.naverSearchAdSecretKey || process.env.NAVER_SEARCH_AD_SECRET_KEY || '',
    customerId: cfg.naverSearchAdCustomerId || process.env.NAVER_SEARCH_AD_CUSTOMER_ID || '',
  };
  const canBid = !cacheOnly && Boolean(searchAd.accessLicense && searchAd.secretKey);
  if (!canBid) console.log('검색광고 키 없음 — 입찰가 없이 황금비 순으로 간다.');
  const db = JSON.parse(fs.readFileSync(warehousePath, 'utf8'));
  if (!db || !Array.isArray(db.seeds)) {
    console.error(`창고를 못 읽었습니다: ${warehousePath}`);
    process.exit(2);
  }

  /*
   * --volumeHistory: 시즌 씨앗의 검색량 이력(seed-volume-history-update.js 가 쌓는다). 없거나 깨졌으면 빈 이력 — 오름세 0 으로
   * 시즌 앞 씨앗도 검색량 큰 순이 된다(첫 실행·이력 없음에도 멈추지 않는다).
   */
  const volumeHistoryPath = arg('volumeHistory') ? path.resolve(arg('volumeHistory')) : '';
  let volumeHistory = null;
  try { volumeHistory = volumeHistoryPath && fs.existsSync(volumeHistoryPath) ? parseHistory(JSON.parse(fs.readFileSync(volumeHistoryPath, 'utf8'))) : null; } catch { volumeHistory = null; }
  const ranker = createRanker({ seeds: db.seeds, history: volumeHistory, now: new Date(startedAt) });
  const reader = createReaderPlan({db,history:volumeHistory,now:new Date(startedAt)});
  const rankCandidates = rows => reader.arrange(rows).sort(nicheBandFirst(()=>0));
  // 후보는 검색량 1만 미만부터 잰다(문서수는 재기 전엔 모르니 검색량이 아는 전부). 시즌 앞 · 오름세 순서는 각 묶음 안에서 산다.
  const poolOrder = nicheBandFirst(ranker.poolOrder);
  console.log(`정렬 — 등급 안에서 해결할 일과 시기 우선 · 시즌 앞(${ranker.months.join('·')}월 피크) 씨앗 ${ranker.groupSize.toLocaleString('ko-KR')}개(검색량 변화 ${ranker.movingCount.toLocaleString('ko-KR')}개)`);

  const requestedTopics=arg('topics').split(',').map(t=>t.trim()).filter(Boolean);
  const knownTopics=NAVER_BLOG_TOPICS.map((t)=>t.label);
  if(requestedTopics.some(t=>!knownTopics.includes(t)))throw new Error('알 수 없는 추천 주제');
  const topics=knownTopics.filter(t=>!requestedTopics.length||requestedTopics.includes(t));
  const byTopic = new Map(topics.map((t) => [t, []]));
  const owner = new Map();
  const selectedKeys = new Set();
  // Give an explicit match precedence over a broad ad suggestion, even if the other topic runs earlier.
  const belongs = (keyword,topic) => !selectedKeys.has(flat(keyword))
    && (owner.get(flat(keyword)) || routeTopic(keyword,topic,topicOfSeed)) === topic;
  // 종목 이름만 친 말('삼성전자' · 'SK하이닉스')은 주가 카드가 답한다 — 창고의 '○○주가' 씨앗이 이름을 알려 준다.
  const listedNames = listedNamesFromSeeds(db.seeds);
  let listedDropped = 0;
  for (const s of db.seeds) {
    if (!Number.isFinite(s?.searchVolume) || s.searchVolume < 500 || s.svEstimated || s.pcSearchVolumeLt10 || s.mobileSearchVolumeLt10) continue;
    const kw = String(s.keyword || '');
    if (kw.length < 2 || kw.length > 15) continue;
    if (judgeAnswerCardKeyword(kw).answerCard || judgeEphemeralKeyword(kw).ephemeral) continue;
    if (isListedName(kw, listedNames)) { listedDropped += 1; continue; }
    const t = routeTopic(kw,topicOfSeed(s),topicOfSeed);
    if (t) owner.set(flat(kw),t);
    if (!t || !byTopic.has(t)) continue;
    byTopic.get(t).push(s);
  }

  console.log(`오늘의 추천키워드 — 창고 ${db.seeds.length.toLocaleString('ko-KR')}개 · 주제 ${topics.length} · 주제당 후보 ${perTopic} · 황금비 ${minRatio}+ 앞 · 나머지 채움 · 시즌 표시(${months.join('·')}월) · 남김 ${keep}`);
  console.log(`  종목 이름 ${listedNames.size}개 확인 · 후보에서 뺀 말 ${listedDropped}개 · 선점 보드 ${goldenBoard ? `${(goldenBoard.rows || []).length}행 합류` : '없음'}`);
  const result = {
    builtAt: startedAt,
    round,
    warehouseBuiltAt: db.builtAt || null,
    perTopic,
    keep,
    ...(cacheOnly ? { recovery: 'fresh-measurement-cache' } : {}),
    selectionVersion: 2,
    minRatio,
    nichePolicy: nichePolicy(minRatio),
    upcomingMonths: months,
    /** 화면이 그대로 옮겨 적을 수 있는 방법 설명 — 숫자의 출처와 한계. */
    method: {
      searchVolume: '검색광고 키워드도구 월간 검색량 실측(PC+모바일)',
      documentCount: '네이버 블로그 오픈 API 문서수 실측 · 24시간 이내 실측은 재사용(행별 measuredAt)',
      daily: '신규 황금 우선 · 부족하면 최근 7일 추천을 다시 실측해 보충하고 재추천·이전 추천 날짜 표시(같은 날 회차는 이어 실을 수 있음)',
      ratio: `검색량 ÷ 문서수 ${minRatio} 이상인 신규 황금 → 재측정한 재추천 황금 → 신규 일반 → 재추천 일반 순 · 같은 등급·추천 이력 안에서 해결할 일과 시기를 먼저 보고, 황금은 동순위에서 실측 입찰가를 참고`,
      volumeTrend: '같은 검색어의 과거·최근 검색광고 월간 검색량 비교(KST 창고 수집일 기준). 하루 검색량이나 방문자 수가 아니며 비교값이 없으면 생략',
      niche: '니치(황금비 기준 이상 · 월 검색량 1만 미만) → 고볼륨 저경쟁(월 검색량 1만+ · 문서 1만↓) → 일반(작은 말인데 황금비 미달) → 대형(월 검색량 1만+ · 문서 1만 초과) 순 · 니치와 고볼륨 저경쟁이 목표에 모자라면 주제의 nicheShortfall 에 모자란 수를 적고 나머지 칸은 행의 tier 로 구분한다(없는 말을 만들어 채우지 않는다)',
      bid: '네이버 검색광고 파워링크 3위 평균 입찰가 실측(PC · 모바일 중 큰 값) — 70원이면 3위 자리까지 광고 경쟁이 없다',
      season: '계절 씨앗의 이번 달·다음 달 주목 시기 표시. 실제 검색량 상승 여부는 별도 측정값으로 확인',
      depth: '월 평균 노출 검색광고 수 실측 · 0 이면 광고주가 없는 말',
      serp: '자리(상위 10개 정면 글·빈자리)는 재지 않았다 — 선점 회차가 브라이트데이터로 잰다',
    },
    topics: [],
  };
  let calls = 0;
  let successes = 0;
  let reused = 0;
  /** 문서수 한 건 — 24시간 안 실측(캐시 또는 행에 실린 실측)은 재사용, 아니면 오픈 API 로 잰다. */
  const measureDocs = async (c, forceLive = false) => {
    const key = flat(c.keyword);
    const cached = !forceLive && (cachedMeasurement(measurements[key]) || cachedMeasurement({ count: c.documentCount, measuredAt: c.measuredAt }));
    if (cached) { reused += 1; return { documentCount: cached.count, measuredAt: cached.measuredAt, cached: true }; }
    // Recovery must never turn a quota failure into fabricated or expired measurements.
    if (cacheOnly) return { documentCount: null, measuredAt: undefined, cached: true };
    let documentCount = null;
    try { documentCount = await getNaverBlogDocumentCount(c.keyword, { config: openApi, forceFresh: forceLive }); } catch { documentCount = null; }
    calls += 1;
    if (!(Number.isFinite(documentCount) && documentCount >= 0)) return { documentCount: null, measuredAt: undefined, cached: false };
    successes += 1;
    const measuredAt = new Date().toISOString();
    measurements[key] = { count: documentCount, measuredAt };
    if (inventoryPath && currentTopic) remember(inventory, c.keyword, { documentCount, measuredAt, searchVolume: c.searchVolume, topic: currentTopic, source: String(c.source || '').split(':')[0] || null });
    return { documentCount, measuredAt, cached: false };
  };
  const toRow = (c, documentCount, measuredAt) => {
    const peak = seasonPeak(c, months);
    return {
      keyword: c.keyword,
      searchVolume: c.searchVolume,
      documentCount,
      measuredAt,
      ratio: Math.round((c.searchVolume / documentCount) * 100) / 100,
      depth: typeof c.depth === 'number' ? c.depth : null,
      comp: c.comp || null,
      source: String(c.source || '').split(':')[0] || null,
      ...(peak ? { seasonPeakMonth: peak } : {}),
    };
  };
  const passesGuards = (kw) => kw.length >= 2 && kw.length <= 15 && !judgeAnswerCardKeyword(kw).answerCard && !judgeEphemeralKeyword(kw).ephemeral && !isListedName(kw, listedNames);
  const chooseRows = (rows,orderGolden) =>
    selectNicheFirst(rows,history,keep,minRatio,orderGolden,ranker.rowOrder,reader.arrange);
  const publishRows = rows => {
    for (const row of rows) selectedKeys.add(flat(row.keyword));
    return rows.map(reader.withEvidence);
  };
  // At most 384 expansion requests + 128 bid requests for 32 topics. Keep
  // the existing 550-call job ceiling while giving thin topics more seeds.
  let expansionRequests = 0;
  // --budgetMinutes: 남은 시간을 남은 주제에 나눠 준다. 없으면 예전처럼 끝까지 잰다(today-picks-budget.js).
  const budget = createTimeBudget({ minutes: Number(arg('budgetMinutes')) || 0, topics: topics.length, keep });
  for (const t of topics) {
    currentTopic = t;
    budget.startTopic();
    const suitable = kw => passesGuards(kw) && belongs(kw,t);
    const sameDayRows = !fresh && Number.isFinite(Date.parse(carried?.builtAt)) && new Date(Date.parse(carried?.builtAt) + 9 * 3600000).toISOString().slice(0, 10) === todayKst
      ? (carried?.topics?.find(topic => topic.topic === t)?.rows || []).filter(row =>
        suitable(String(row.keyword)) && isOpen(row.keyword) && row.searchVolume >= 500
        && cachedMeasurement({count:row.documentCount,measuredAt:row.measuredAt})) : [];
    // 대형 황금만으로 목표가 찬 주제는 그대로 두지 않는다 — 니치 · 고볼륨 저경쟁이 목표만큼 있을 때만 이어 싣기로 건너뛴다.
    if (sameDayRows.length >= keep && (cacheOnly || countFront(sameDayRows,minRatio)>=keep)) {
      const rows=publishRows(chooseRows(sameDayRows,orderGoldenByMoney));
      result.topics.push({topic:t,candidates:rows.length,measured:rows.length,golden:rows.filter(row=>row.ratio>=minRatio).length,targetCount:keep,shortfall:0,...tierSummary(rows,keep,minRatio),rows});
      reused+=rows.length;
      console.log(`  ${t} 유효한 ${rows.length}개 유지 — 부족한 주제만 추가 수집`);
      continue;
    }
    const prev = resumedTopics.get(t);
    if (resumed?.selectionVersion === 2 && resumed?.round?.id === round.id && prev && countFront(prev.rows,minRatio) >= keep && prev.rows.length === keep && prev.rows.every(row => suitable(String(row.keyword)) && !history.has(flat(row.keyword)) && isOpen(row.keyword) && cachedMeasurement({count:row.documentCount,measuredAt:row.measuredAt}))) {
      const rows=publishRows(chooseRows(prev.rows,orderGoldenByMoney));
      result.topics.push({...prev,rows,targetCount:keep,shortfall:0,...tierSummary(rows,keep,minRatio)});
      console.log(`  ${t.padEnd(8)} 이전 결과 재사용 — 황금 ${prev.golden} 이미 찼다`);
      continue;
    }
    const golden = [];
    const others = []; // 비황금 — 황금이 모자라면 황금비 순으로 뒤를 채운다
    const measuredKeys = new Set();
    const keepRow = (row) => { measuredKeys.add(flat(row.keyword)); if (row.ratio >= minRatio) golden.push(row); else others.push(row); };
    const outOfTime = (part) => budget.spent(golden.length + others.length, part);
    // 1) 이미 황금으로 잰 말(직전 판 · 선점 보드)을 먼저 — 오래된 실측은 다시 잰다. 황금이 아니게 됐으면 채움으로 내려간다.
    // 선측정 = 직전 판 · 보관함 · 재고 · 선점 보드의 황금(어제 실린 말 제외). 재고가 크면 주제당 keep × 3 까지만 다시 잰다.
    const remembered = [...archivedGoldenRows(archivedBoards, t, minRatio), ...inventoryGoldenRows(inventory, t, minRatio, Date.parse(startedAt))];
    const priorCandidates=[...sameDayRows,...priorGoldenRows(carried, goldenBoard, t, minRatio, remembered)];
    const prior = rankCandidates([...new Map(priorCandidates
      .filter((c) => c.searchVolume>=500 && suitable(String(c.keyword)) && isOpen(c.keyword)).map(c=>[flat(c.keyword),c])).values()]).slice(0, keep * 3);
    for (let at=0;at<prior.length && !outOfTime();at+=4) {
      const measured=await Promise.all(prior.slice(at,at+4).map(async item=>({item,...await measureDocs(item)})));
      for(const row of measured)if(Number.isFinite(row.documentCount)&&row.documentCount>0)keepRow(toRow(row.item,row.documentCount,row.measuredAt));
      if(measured.some(row=>!row.cached))await sleep(gapMs);
    }
    const priorGolden = golden.length;
    // 기본 목록(니치 + 고볼륨 저경쟁)에 드는 황금 수 — 대형 황금은 목표를 채워 주지 않는다(2026-11-15).
    const front = () => countFront(golden, minRatio);
    // 2) 창고 후보 — 신규를 먼저 측정한다. 부족할 때만 별도 예산 안에서 과거 추천을 오래된 순으로 잰다.
    const pools = candidatePools(byTopic.get(t).filter(c=>belongs(c.keyword,t) && (!fresh || isOpen(c.keyword))), history, perTopic, poolOrder,rankCandidates);
    const cand = pools.fresh.filter((c) => isOpen(c.keyword) && !measuredKeys.has(flat(c.keyword)));
    for (let at=0;at<cand.length;) {
      const c=cand[at];
      // 신규가 충분하면 반복 후보는 재지 않는다. 니치·고볼륨 저경쟁 황금이 목표만큼 차면 조기 종료한다(후보 상한 perTopic 은 그대로).
      // 시간이 모자라면 몫의 70%에서 멈춰, 전에 황금이던 말을 다시 재는 단계에 나머지를 남긴다.
      if (front() >= keep || outOfTime(0.7)) break;
      const batch=cand.slice(at,at+Math.min(4,Math.max(1,keep-front())));
      at+=batch.length;
      const measured=await Promise.all(batch.map(async item=>({item,...await measureDocs(item)})));
      for(const row of measured)if(Number.isFinite(row.documentCount)&&row.documentCount>0)keepRow(toRow(row.item,row.documentCount,row.measuredAt));
      if(measured.some(row=>!row.cached))await sleep(gapMs);
    }
    /*
     * 3) 연관어 확장(2026-10-11 사장님 "설계해서 진행해봐") — 어제 실린 말 금지 뒤 황금이 171 · 12주제 0개였다.
     * 황금이 목표에 못 미치면 그날 황금(없으면 큰 후보)을 씨앗으로 검색광고 연관어를 받아(검색량 동봉) 문서 수만 잰다.
     */
    let expanded = 0;
    if (canBid && expandSeedCount > 0 && front() < keep && !outOfTime(0.7) && typeof getNaverSearchAdKeywordSuggestions === 'function') {
      const pool = [];
      const focused={영화:['영화','영화추천'],음악:['음악','노래','악기'],
        드라마:['드라마','한국드라마','중국드라마','일본드라마','미국드라마','넷플릭스드라마','티빙드라마','디즈니플러스드라마','드라마추천','완결드라마',
          '영국드라마','태국드라마','대만드라마','터키드라마','미드추천','중드추천','일드추천','로맨스드라마','판타지드라마','사극드라마','스릴러드라마','숏드라마','드라마원작소설'],
        '스타·연예인':['연예인','아이돌'],방송:['방송','예능']};
      const coverage=typeof coverageForTopic==='function' ? coverageForTopic(t)?.seedTerms || [] : [];
      const seedQueries=[...new Map([...(focused[t]||[]),...coverage,...expansionSeeds(golden,[...others,...byTopic.get(t)],expandSeedCount,nicheBandFirst())].map(seed=>[flat(seed),seed])).values()].slice(0,expandSeedCount);
      for (const seed of seedQueries) {
        if (expansionRequests >= 384) break;
        expansionRequests += 1;
        let list = [];
        try { list = await getNaverSearchAdKeywordSuggestions(searchAd, seed, 300); } catch (error) {
          console.log(`  !! ${t} 연관어(${seed}) — ${String((error && error.message) || error).slice(0, 70)}`);
        }
        pool.push(...relatedCandidates(seed, list, { minVolume: 500, isOpen, measured: measuredKeys, guard: suitable,
          requireSharedToken: !(focused[t]||[]).some(anchor=>flat(anchor)===flat(seed)) }));
        await sleep(gapMs);
      }
      const seenRelated = new Set();
      // 검색량 1만 미만 연관어부터 잰다 — 대형 연관어에 문서수 호출을 먼저 쓰지 않는다.
      const related = pool.sort(nicheBandFirst()).filter((c) => { const k = flat(c.keyword); if (seenRelated.has(k)) return false; seenRelated.add(k); return true; });
      for (const c of rankCandidates(related).slice(0, expandMeasure)) {
        if (front() >= keep || outOfTime(0.85)) break;
        const { documentCount, measuredAt, cached } = await measureDocs(c);
        if (Number.isFinite(documentCount) && documentCount > 0) {
          const before = golden.length;
          keepRow(toRow(c, documentCount, measuredAt));
          if (golden.length > before) expanded += 1;
        }
        if (!cached) await sleep(gapMs);
      }
    }
    // 신규 탐색·확장을 마친 뒤에만 최근 추천을 다시 실측한다. 캐시 복구·강제 신규 모드는 보충하지 않는다.
    if (!fresh && !cacheOnly && front() < keep) {
      // 검색량 1만 미만 재추천 후보를 먼저 다시 잰다(같은 묶음 안은 원래 순서 — 정렬은 안정적이다). keep*3 상한은 그대로.
      const repeatedCandidates=rankCandidates([...new Map([...priorCandidates,...pools.repeated]
        .filter(c=>blocked.has(flat(c.keyword)) && c.searchVolume>=500 && suitable(String(c.keyword)) && !measuredKeys.has(flat(c.keyword)))
        .map(c=>[flat(c.keyword),c])).values()]).slice(0,keep*3);
      for(let at=0;at<repeatedCandidates.length && front()<keep && !outOfTime();at+=4) {
        const measured=await Promise.all(repeatedCandidates.slice(at,at+4).map(async item=>({item,...await measureDocs(item,true)})));
        for(const row of measured)if(Number.isFinite(row.documentCount)&&row.documentCount>0)keepRow(toRow(row.item,row.documentCount,row.measuredAt));
        if(measured.some(row=>!row.cached))await sleep(gapMs);
      }
    }
    const shown = chooseRows([...golden,...others]);
    let bids = new Map();
    if (canBid && shown.length > 0) {
      try { bids = await getNaverSearchAdBidPairs(searchAd, shown.map((row) => row.keyword)); } catch (error) {
        console.log(`  !! ${t} 입찰가 — ${String((error && error.message) || error).slice(0, 70)}`);
      }
    }
    const priced = (row) => ({ ...row, money: moneyBidOf(bids.get(bidKey(row.keyword))) });
    // 같은 등급·신규 여부·독자 수요 안의 순서에만 입찰가를 사용한다.
    const selected = selectNicheFirst(shown.map(priced),history,keep,minRatio,orderGoldenByMoney,ranker.rowOrder,reader.arrange);
    // 연관 황금 재료 = 이번 회차에 잰 황금 + 14일 재고 황금(그 주제) — 추가 호출 없음. 판에 실린 말은 연관에서 뺀다.
    const relatedPool = [...golden, ...inventoryGoldenRows(inventory, t, minRatio, Date.parse(startedAt))
      .filter(r=>suitable(String(r.keyword))).map((r) => ({ ...r, ratio: Math.round((r.searchVolume / r.documentCount) * 100) / 100 }))];
    const rows = publishRows(attachRelated(markUltra(selected, isGoldenSss), relatedPool, { minRatio, limit: 5, isUltra: isGoldenSss }));
    const goldenCount=rows.filter(row=>row.ratio>=minRatio).length;
    result.topics.push({ topic: t, candidates: cand.length, measured: golden.length + others.length, golden: goldenCount, priorGolden, expandedGolden: expanded, targetCount:keep, shortfall:keep-rows.length, ...tierSummary(rows,keep,minRatio), rows });
    const repeated = rows.filter((r) => r.freshness.status === 'repeated').length;
    const tiers = tierSummary(rows, keep, minRatio);
    console.log(`  ${t.padEnd(8)} 선측정 황금 ${String(priorGolden).padStart(2)} · 후보 ${String(cand.length).padStart(3)} · 연관 확장 황금 ${String(expanded).padStart(2)} → 황금 ${String(goldenCount).padStart(2)} + 채움 ${String(rows.length - goldenCount).padStart(2)}  (니치 ${tiers.nicheCount} · 고볼륨 저경쟁 ${tiers.midCount} · 모자람 ${tiers.nicheShortfall} · 7일 신규 ${rows.length - repeated}/${rows.length} · 누적 호출 ${calls})`);
    // Keep partial work separate: a failed run never replaces a previously good public payload.
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(`${outPath}.partial`, JSON.stringify(result, null, 1), 'utf8');
    if (cachePath) {
      fs.mkdirSync(path.dirname(cachePath), { recursive: true });
      fs.writeFileSync(cachePath, JSON.stringify(measurements), 'utf8');
    }
  }
  const previousScope=requestedTopics.length && carried ? {...carried,topics:(carried.topics||[]).filter(t=>requestedTopics.includes(t.topic))}:carried;
  if (!canPublish(result, previousScope, calls, successes)) throw new Error('실측 실패 또는 주제 누락 — 직전 발행본을 유지합니다.');
  result.changes = describeChanges(result, carried);
  result.measurements = { requested: calls, reused, succeeded: successes };
  const selected = result.topics.flatMap(topic=>topic.rows);
  const repeatedCount = selected.filter(row=>row.freshness.status==='repeated').length;
  result.novelty = {windowDays:WINDOW_DAYS,newCount:selected.length-repeatedCount,repeatedCount,blockedYesterday:blocked.size,fresh};
  result.history = updateHistory(carried,selected,result.builtAt);
  fs.writeFileSync(`${outPath}.partial`, JSON.stringify(result, null, 1), 'utf8');
  fs.renameSync(`${outPath}.partial`, outPath);
  if (inventoryPath) {
    fs.mkdirSync(path.dirname(inventoryPath), { recursive: true });
    const saved = inventoryToJson(inventory, Date.now());
    fs.writeFileSync(inventoryPath, JSON.stringify(saved), 'utf8');
    console.log(`황금 재고 저장 — ${Object.keys(saved.entries).length.toLocaleString('ko-KR')}개`);
  }
  const total = result.topics.reduce((n, t) => n + t.rows.length, 0);
  const goldenTotal = result.topics.reduce((n, t) => n + t.golden, 0);
  if (budget.cutTopics() > 0) console.log(`시간 나눠 쓰기 — ${budget.cutTopics()}개 주제는 제 몫의 시간까지만 더 찾았다(목록은 모두 채움)`);
  console.log(`끝 — 행 ${total} · 황금 비율 ${goldenTotal} · 채움 ${total - goldenTotal} · 오픈 API 호출 ${calls} → ${outPath}`);
  process.exit(0);
}

module.exports = { main };

if (require.main === module) main().catch((error) => {
  console.error(`오늘의 추천키워드 실패: ${error && error.stack ? error.stack : error}`);
  process.exit(1);
});
