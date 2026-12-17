import type { FactCard } from './topic-briefs';

// 뉴스가 새로 나온 것과 독자가 오늘 판단할 것이 생긴 것은 별개다.
// 아래 점수는 12건 본문·24건 생성 입력의 순서를 정할 뿐 검색량/인기/노출 지표로 저장하지 않는다.
const DAY = 86_400_000;
const action = /신청|접수|예약|예매|환불|환급|리콜|무상\s*수리|해지|등록|발급|운행|갈아타|접종|가입|이용|보관법|조리법|설치|구입|수령|돌봄|청약/;
const criterion = /(?:신청|지원|수혜|적용|이용|할인|참여|리콜|접종|환급)\s*대상|대상자|자격|요건|기준|조건|예외|기간|마감|시간표|운영\s*시간|요금|가격|비용|이용료|할인|한도|부담|서류|방법|신청처|경로|중계|일정|공제/;
const change = /변경|달라|인상|인하|확대|연장|개편|시행|적용|오픈|시작|재개|중단|결방|개통|운휴|단축|취소|지연|주의보/;
const reusable = /차이|비교|대처|구별|계산|확인법|선택|준비물|준비법|이용법|사용법|관리법|예방법|보관|바뀐|전후|수칙/;
const interest = /원작|장면|결말|반전|편성|공개일|방송\s*시간|개봉일|관전|출전|대진|선발|경기\s*일정|복귀|신기록|볼거리|체험|관람/;
const promotion = /업무\s*협약|업계\s*최초|역대\s*최대|판매\s*목표|매출|영업\s*이익|시상식|공로상|기념식|브랜드\s*대상|수상|포토월|기념\s*촬영/;
const expired = /(?:마감|종료|매진)(?:됐|되었|했다|된|돼|되며|완료)|성료|전석\s*매진|접수\s*종료\s*후/;
const reopened = /(?:추가|취소분)\s*(?:모집|접수|예약|예매)|(?:신청|모집|접수|예약|예매)\s*(?:재개|연장)/;
const rumor = /루머|확인되지\s*않은|복귀설|열애설|사망설|불륜설|충격|경악|발칵|실검\s*장악/;

type Candidate = { fact: FactCard; day: string };

/** Schedule proximity is useful only with an actionable event, not a stray date in the snippet. */
function schedulePriority(fact: FactCard, today: string, content: string): number {
  if (expired.test(content) && !reopened.test(content)) return -8;
  if (!action.test(content) && !interest.test(content) && !change.test(content)) return 0;
  const days = fact.dates.map(date => (Date.parse(date) - Date.parse(today)) / DAY);
  if (days.some(n => n >= 0 && n <= 7)) return 3;
  if (days.some(n => n > 7 && n <= 30)) return 1;
  if (days.length && days.every(n => n > 60)) return -2;
  return 0;
}

function priority({fact, day}: Candidate, today: string): number {
  const content = fact.title + ' ' + fact.snippet;
  const practical = action.test(content), condition = criterion.test(content);
  const age = (Date.parse(today) - Date.parse(day)) / DAY;
  const fresh = age === 0 ? 4 : age === 1 ? 3 : age <= 3 ? 1 : age <= 5 ? 0 : -4;
  const reader = (practical ? 2 : 0) + (condition ? 2 : 0) + (practical && condition ? 2 : 0);
  const relevant = practical || condition || interest.test(content);
  const reason = change.test(content) && relevant ? 2 : 0;
  const depth = reusable.test(content) ? 2 : 0;
  const hook = interest.test(content) ? 3 : 0;
  const distraction = (promotion.test(fact.title) ? 3 : 0) + (rumor.test(fact.title) ? 7 : 0);
  return fresh + reader + reason + depth + hook + schedulePriority(fact, today, content) - distraction;
}

// 같은 보도자료가 여러 매체에서 반복돼도 다른 사건의 본문을 읽을 자리는 남긴다.
// 비교만을 위한 키다. 각 기사의 원문·출처·식별자를 병합하거나 제거하지 않는다.
function grams(title: string): Set<string> {
  const compact = title.normalize('NFKC').toLowerCase().replace(/\[[^\]]{1,20}\]/g,'').replace(/[^a-z0-9가-힣]/g,'').slice(0,120);
  return new Set(Array.from({length:compact.length - 2}, (_,i) => compact.slice(i,i+3)));
}

function similar(a: Set<string>, b: Set<string>): boolean {
  const longest = Math.max(a.size,b.size);
  if (longest < 6 || Math.min(a.size,b.size) < longest * 0.65) return false;
  let common = 0;
  for (const token of a) if (b.has(token)) common++;
  return common >= longest * 0.65;
}

export function orderReaderFacts(input: Candidate[], today: string): FactCard[] {
  const scored = input.map(item => ({
    ...item, points: priority(item,today), grams: grams(item.fact.title),
    readable: /^https:\/\/(?:n\.)?news\.naver\.com\//i.test(item.fact.newsUrl || item.fact.link),
    time: Date.parse(item.fact.publishedAt),
  })).sort((a,b) => b.points - a.points || Number(b.readable) - Number(a.readable) || b.time - a.time);
  const ranked = scored.map((item, i) => {
    // 다른 매체의 유사 제목은 작은 동점 보정뿐이다. 독립 확인이나 검색 급등의 증거가 아니다.
    let earlier = 0;
    let mentioned = false;
    scored.forEach((row, j) => {
      if (i === j || !similar(row.grams, item.grams)) return;
      if (j < i) earlier++;
      if (item.day === today && row.day === today && item.fact.press && row.fact.press
        && row.fact.press !== item.fact.press && row.fact.link !== item.fact.link) mentioned = true;
    });
    return { fact:item.fact, priority:item.points + (mentioned ? 0.5 : 0) - 9 * earlier };
  });
  return ranked.sort((a,b) => b.priority - a.priority).map(row => row.fact);
}
