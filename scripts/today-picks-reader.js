'use strict';
// Editorial order only. These signals never change measured volume, grade, ratio, bid or the freshness gate.
const { normalizeKeyword: flat } = require('./today-picks-selection');
const { kstDayNumber, pointsOf, volumeAtOrBefore, MAX_REF_AGE_DAYS } = require('./today-picks-volume-history');
const { seasonPeak, upcomingMonths } = require('./today-picks-rising');
const { ACTION, CHOICE, LOW_VALUE, VARIANT, calendarFit } = require('./today-picks-intent');

// A keyword suggested for a topic is not necessarily about that topic. Route only explicit terms.
// Use seed-db's own rules for the remaining phrases, without the broad industry/source fallback.
const TOPIC_TERMS = [
  ['육아·결혼', /(?:아기|아동|어린이|유아|여아|남아)크리스마스(?:옷|의상|원피스|망토)/],
  ['인테리어·DIY', /(?:크리스마스(?:가렌드|가랜드|장식|모빌|diy|리스|트리|전구|쿠션)|스위치커버)$/],
  ['공연·전시', /사진전예약|티켓양도|공연장시야|취소표/],
  ['요리·레시피', /절임배추\d+kg|(?:겉절이|걷절이|무침|깍두기)하는법$/],
  ['문학·책', /도서관대출|전자책대여|독후감|서평쓰기|소설추천/],
  ['상품리뷰', /(?:콤프레샤|컴프레서|손톱깎이|선물세트|바디필로우|무선청소기|공기청정기|가습기|멀티탭|경추베개|탄소매트|텀블러|샤워필터|주방칼|라벨프린터)(?:추천|후기|가격|비교|순위)?$/],
  ['패션·미용', /(?:스카프매는법|청바지|원피스코디|파티룩|맨투맨|헤어밀크|헤어브러쉬|겨울코디|선크림추천)$/],
  ['요리·레시피', /(?:담그는법|만드는레시피|조리법|요리법|손질법|김치담그기|찌개끓이는법|맛있게먹는법)$/],
  ['원예·재배', /(?:분갈이|물주기|파종시기|모종심기|삽목방법|재배법|병충해방제|화분갈이)$/],
  ['좋은글·이미지', /(?:축하문구|인사말|위로문자|부고문자답장|감사문구|조문답례글)$/],
  ['비즈니스·경제', /연말정산|소득공제|세액공제|종합소득세|급여명세서|전세보증금/],
  ['국내여행', /캠핑장(?:추천|예약|후기|요금)?$|기차표예매|고속버스예매|눈꽃열차예약|에버랜드발렛파킹/],
  ['세계여행', /기내반입|수하물규정|입국신고서|여권발급|여권갱신/],
  ['영화', /상영일정|관람등급|쿠키영상|영화관특전/],
  ['교육·학문', /모의고사|윈터스쿨|성적표조회|대학정시/],
  ['음악', /피아노악보|기타악보|악기조율/],
  ['게임', /(?:게임공략|게임랭킹|게임쿠폰|게임순위|게임사양|rpg공략|트래픽피버공략)$/],
];

function routeTopic(keyword, fallback, topicOfSeed) {
  const key = flat(keyword);
  const existing = topicOfSeed({keyword:String(keyword).normalize('NFKC').replace(/\s+/g,'')});
  // Pet supplies and plant care must not turn into general goods or recipes on a suffix alone.
  if (existing === '반려동물' || /원예|화분|관엽식물/.test(key)) return existing || fallback;
  return TOPIC_TERMS.find(([,pattern]) => pattern.test(key))?.[0] || existing || fallback;
}

const dayLabel = day => new Date(day * 86400000).toISOString().slice(0,10);

function volumeChange(history, keyword, day, current) {
  if (!Number.isInteger(day) || !Number.isSafeInteger(current) || current <= 0) return null;
  const points = pointsOf(history,keyword);
  if (!points) return null;
  const before = [12,3].map(lag=>volumeAtOrBefore(points,day-lag))
    .find(point=>point && point[0]>=day-MAX_REF_AGE_DAYS && Number.isSafeInteger(point[1]) && point[1]>0);
  return before ? {fromDay:dayLabel(before[0]),toDay:dayLabel(day),fromVolume:before[1],toVolume:current} : null;
}

// Only the snapshot date is a dated observation of monthly search volume. measuredAt belongs to document count.
function createReaderPlan({db,history,now}) {
  const built = Date.parse(db.builtAt);
  const day = kstDayNumber(built);
  const recent = built <= now.getTime() && kstDayNumber(now.getTime()) - day <= 1;
  const months = upcomingMonths(now);
  const year = new Date(now.getTime()+9*3600000).getUTCFullYear();
  const seeds = new Map(db.seeds.filter(s=>s && !s.svEstimated && !s.pcSearchVolumeLt10 && !s.mobileSearchVolumeLt10)
    .map(seed=>[flat(seed.keyword),seed]));
  const trendOf = (row, key) => {
    const seed = seeds.get(key);
    if (!recent || !seed || seed.searchVolume!==row.searchVolume) return null;
    return volumeChange(history,key,day,seed.searchVolume);
  };
  // Archived rows can have a shortened "month" source. Recover a badge from the seed, never the text.
  const peakOf = (row,source) => seasonPeak(source,months)
    || (months.includes(row.seasonPeakMonth) ? row.seasonPeakMonth : null);
  const priority = (row,key) => {
    const yearMatch = /(?:^|\D)(20\d\d)(?:년|학년도|축제|행사|접수|모집|일정)/.exec(key);
    if (LOW_VALUE.test(key) || (yearMatch && Number(yearMatch[1])<year)) return 0;
    const source = seeds.get(key) || row;
    const peak = peakOf(row,source);
    const trend = trendOf(row,key);
    const change = trend ? trend.toVolume/trend.fromVolume : null;
    const inSeason = calendarFit(key,months[0]);
    const task = ACTION.test(key);
    const choice = CHOICE.test(key);
    if (!task && !choice) return 2; // Preserve the validated seasonal order among open-ended searches.
    if (change !== null && change<=0.9) return 3;
    if (change !== null && change>=1.1) return task ? 8 : 6;
    if (peak === months[0] || inSeason) return task ? 7 : 5;
    if (peak === months[1]) return task ? 6 : 5;
    if (inSeason===false || /^month:(?:[1-9]|1[0-2])$/.test(source.source)) return 1;
    return task ? 5 : 4;
  };

  // Keep the existing order for ties. Give another problem a turn before further variants of the first.
  function arrange(rows) {
    const counts = new Map();
    return rows.map(row=>{
      const key = flat(row.keyword);
      const band = priority(row,key);
      const stem = key.replace(VARIANT,'');
      const family = band+'|'+(stem.length>=3 ? stem : key);
      const repeat = counts.get(family) || 0;
      counts.set(family,repeat+1);
      return {row,band,repeat};
    }).sort((a,b)=> b.band-a.band || a.repeat-b.repeat).map(item=>item.row);
  }

  function withEvidence(row) {
    const {volumeTrend: previousTrend, seasonPeakMonth: previousMonth, ...rest} = row;
    const key = flat(row.keyword);
    const volumeTrend = trendOf(row,key);
    const seasonPeakMonth = peakOf(row,seeds.get(key) || row);
    return {...rest,...(volumeTrend ? {volumeTrend} : {}),...(seasonPeakMonth ? {seasonPeakMonth} : {})};
  }
  return {arrange,withEvidence};
}

module.exports = {createReaderPlan,routeTopic};
