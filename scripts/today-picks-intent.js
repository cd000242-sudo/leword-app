'use strict';

// Lexical cues about what a reader is trying to do. They are not measurements of search demand.
const ACTION = /신청|준비물|제출서류|필요서류|발급|신고방법|해결|안될때|오류|미납|동파|방전|고장|예방|환급|환불|예약|예매|취소|해지|재발급|갱신|교체|설정|복구|납부|접수|면제|사용처|기한|마감|절약|유의사항|주의사항|준비서류|입금일|지급일|자격요건|신청대상|자격조건|보관법|손질법|세탁법|작성법|구별법|대처법|키우기|물주기|분갈이|레시피|하는법|쓰는법|매는법|담그는법|가볼만한곳|여행코스|등산코스|주차장|수수료|반입규정|반입금지|차이점|장단점|비교|공략|답장|인사말|청구$|조건$|방법$/;
const CHOICE = /언제|얼마|비용|가격|요금|일정|준비|시기|차이|단점|후기|조회|양식|가입|기준|원인|증상|할인|추천|순위|독후감|악보|관람등급|촬영지|문구|결말해석|줄거리|개봉일|명당|입문|독학/;
const LOW_VALUE = /무료(?:티비|tv|다시보기|영화사이트)|무료스트리밍|실시간티비|불법다운로드|유출본|토렌트|탈옥|사설토토|성인용/;
const VARIANT = /(?:신청방법|방법|조건|서류|비용|하는법|가격|추천|비교|후기|조회|일정|요금|준비물|신청|시기|자격|절차|기간|대상|예약){1,3}$/;

// Use explicit calendar language only for editorial ordering. Do not issue a measured seasonal badge.
const ANNUAL = [
  [/연말정산|세액공제|소득공제/, [12,1,2]],
  [/빙어|눈꽃|스키장|겨울|동파|난방|스노우타이어/, [11,12,1,2]],
  [/크리스마스|송년회/, [11,12]],
  [/벚꽃|봄꽃/, [3,4]],
  [/장마|폭염|냉방|여름휴가|해수욕장/, [5,6,7,8]],
  [/단풍|가을축제/, [9,10,11]],
];
function calendarFit(key,month) {
  const target = /(?:^|\D)(1[0-2]|0?[1-9])월(?!급|세)/.exec(key);
  if (target) return Number(target[1]) === month || Number(target[1]) === month % 12 + 1;
  const season = ANNUAL.find(([terms])=>terms.test(key));
  return season ? season[1].includes(month) : undefined;
}

module.exports = {ACTION,CHOICE,LOW_VALUE,VARIANT,calendarFit};
