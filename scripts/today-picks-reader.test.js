'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createReaderPlan, routeTopic } = require('./today-picks-reader');
const { parseHistory, kstDayNumber } = require('./today-picks-volume-history');
const { selectNicheFirst } = require('./today-picks-niche');
const { trackedScope } = require('./today-picks-rising');

const now = new Date('2026-12-17T11:10:30+09:00');
const builtAt = '2026-12-16T15:10:30Z';
const day = kstDayNumber(Date.parse(builtAt));
const seed = (keyword, source = 'hint', searchVolume = 4000) => ({ keyword, source, searchVolume });
const row = (keyword) => ({...seed(keyword),documentCount:1000,ratio:4});
const words = rows => rows.map(r=>r.keyword);
const planFor = (seeds, entries = {}, stamp = builtAt) =>
  createReaderPlan({ db:{seeds, builtAt:stamp}, history:parseHistory({version:1,entries}), now });

test('주제 판별은 확실한 실물·행동 단서를 우선하고 모호한 이름은 출처 분류를 보존한다', () => {
  const fallback = () => null;
  assert.equal(routeTopic('콜라보 콤프레샤', '게임', fallback), '상품리뷰');
  assert.equal(routeTopic('구포국수선물세트','원예·재배',fallback),'상품리뷰');
  assert.equal(routeTopic('777손톱깎이','비즈니스·경제',fallback),'상품리뷰');
  assert.equal(routeTopic('원예가위 손질법','원예·재배',fallback),'원예·재배');
  assert.equal(routeTopic('도서관 대출 연장','비즈니스·경제',()=> '비즈니스·경제'),'문학·책');
  assert.equal(routeTopic('이시가키 항공권','국내여행',()=>'세계여행'),'세계여행');
  assert.equal(routeTopic('꽃보다남자','드라마',fallback),'드라마');
  assert.equal(routeTopic('강아지 손톱깎이','반려동물',()=>'반려동물'),'반려동물');
  assert.equal(routeTopic('자동차 와이퍼 교체','자동차',fallback),'자동차');
  assert.equal(routeTopic('크리스마스가렌드','문학·책',fallback),'인테리어·DIY');
  assert.equal(routeTopic('유아 크리스마스옷','문학·책',fallback),'육아·결혼');
  assert.equal(routeTopic('강원도 절임배추 20kg','원예·재배',fallback),'요리·레시피');
  assert.equal(routeTopic('1인용 가습기 청소방법','인테리어·DIY',fallback),'인테리어·DIY');
});

test('시즌 자료와 함께 소규모 문제 해결형 검색어도 기존 이력 예산 안에서 관찰한다', () => {
  const tracked = trackedScope(now);
  assert.equal(tracked(seed('보험 해지 방법')),true);
  assert.equal(tracked(seed('기기 오류 해결')),true);
  assert.equal(tracked(seed('시즌','month:2',12000)),true);
  assert.equal(tracked(seed('의미없는상표')),false);
  assert.equal(tracked(seed('대출 신청 조건','biztp:34',450)),false);
  assert.equal(tracked(seed('대출 신청 조건','biztp:34',150000)),false);
  assert.equal(tracked(seed('기기 탈옥 방법')),false);
  assert.equal(tracked({...seed('연말정산신청방법','month:1'),svEstimated:true}),false);
});

test('계절 정보가 누락돼도 구체적인 달·연말 주제가 제때 보이고 노이즈는 뒤에 둔다', () => {
  const list = ['기기탈옥방법','무료티비','여름휴가예약','청소방법','연말정산신청방법','12월공연예약'].map(row);
  const plan = planFor([]);
  assert.deepEqual(words(plan.arrange(list)),['연말정산신청방법','12월공연예약','청소방법','여름휴가예약','기기탈옥방법','무료티비']);
  const nearFlat = [seed('청소방법'),seed('세탁방법')];
  const plan2 = planFor(nearFlat,{세탁방법:[[day-3,3999]]});
  assert.equal(plan2.arrange(nearFlat)[0].keyword,'청소방법');
});

test('월간 검색량 두 시점만 싣고 측정 날짜, 키워드, 검색량이 안 맞거나 오래된 이력은 버린다', () => {
  const item = seed('동파 예방 방법','month:12');
  const entries = {동파예방방법:[[day-19,700],[day-12,1000],[day-3,1500],[day,4000]]};
  const plan = planFor([item],entries);
  const trend = plan.withEvidence({...row(item.keyword),source:'month'}).volumeTrend;
  assert.deepEqual(trend,{fromDay:'2026-12-05',toDay:'2026-12-17',fromVolume:1000,toVolume:4000});
  assert.equal(plan.withEvidence({...row(item.keyword),source:'month'}).seasonPeakMonth,12);
  assert.equal(plan.withEvidence({...row('지난 시즌'),seasonPeakMonth:9}).seasonPeakMonth,undefined);
  assert.equal(plan.withEvidence({...row('다음 시즌'),seasonPeakMonth:1}).seasonPeakMonth,1);
  assert.equal(plan.withEvidence({...item,searchVolume:6000}).volumeTrend,undefined);
  assert.equal(plan.withEvidence(row('동파 예방')).volumeTrend,undefined);
  for (const stamp of ['','2025-12-01','2026-12-18T11:00:00+09:00']) {
    assert.equal(planFor([item],entries,stamp).withEvidence(item).volumeTrend,undefined);
  }
  for (const points of [[[day-31,100]],[[day-1,3000]],[[day+2,1000]],[[day-12,0]]]) {
    assert.equal(planFor([item],{동파예방방법:points}).withEvidence(item).volumeTrend,undefined);
  }
  assert.equal(planFor([item],{동파예방방법:[[day-4,3200]]}).withEvidence(item).volumeTrend.fromDay,'2026-12-13');
});

test('시기와 실측 상승이 맞는 행동형, 상시 문제 해결, 떨어지는 계절·지난 행사·일반 상표명을 구분한다', () => {
  const seeds = [seed('어떤브랜드'),seed('보험해지방법'),seed('동파예방방법','month:12'),
    seed('연말정산신청방법','month:1'),seed('여름축제예약','month:7'),seed('2024년축제예약')];
  const plan = planFor(seeds,{동파예방방법:[[day-12,4800]],연말정산신청방법:[[day-12,1800]]});
  const ranked = plan.arrange(seeds);
  assert.equal(ranked[0].keyword,'연말정산신청방법');
  assert.equal(ranked[1].keyword,'보험해지방법');
  assert.ok(words(ranked).indexOf('동파예방방법')<words(ranked).indexOf('여름축제예약'));
  assert.equal(planFor(seeds).arrange(seeds)[0].keyword,'동파예방방법');
  assert.equal(seeds[0].keyword,'어떤브랜드');
});

test('의도와 다양성은 등급·신규·황금 그룹 안에서만 고려하며 같은 목적의 표현 변형은 뒤로 보낸다', () => {
  const input = ['일반상표','보험해지방법','보험해지조건','자동차세납부방법','월세공제조건'].map(row);
  const repeated = new Map([['월세공제조건','2026-12-15']]);
  const plan = planFor([]);
  const paidOrder = list => [...list].sort((a,b)=>Number(b.keyword==='일반상표')-Number(a.keyword==='일반상표'));
  const ranked = selectNicheFirst([...input,{...row('바우처신청방법'),searchVolume:11000}],
    repeated,6,1,paidOrder,undefined,plan.arrange);
  assert.deepEqual(words(ranked),['보험해지방법','자동차세납부방법','보험해지조건','일반상표','월세공제조건','바우처신청방법']);
  assert.equal(ranked[4].freshness.status,'repeated');
  assert.equal(ranked[5].tier,'mid');
});
