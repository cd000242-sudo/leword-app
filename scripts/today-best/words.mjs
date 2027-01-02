/** Words only: no network, no files. What counts as the same word, what is never a topic, and which words are about money. */

export const norm = (keyword) => String(keyword ?? '').normalize('NFKC').replace(/\s+/g, '').toUpperCase();

/** What people look up to get, keep or pay less money. These belong to 비즈니스·경제, whatever the ad category said. */
export const MONEY = /지원금|보조금|환급|수당|장려금|바우처|급여(?!체)|소득공제|세액공제|연금(?!술)|감면|지원사업|생계비|실업급여|대출|적금|예금|금리|세금|연말정산|종합소득세|양도소득세|부가세|부가가치세|건강보험료|건보료|최저임금|퇴직금|주휴|4대보험|소상공인|정책자금|신용점수|카드포인트|전기요금|전기세|난방비|가스비|자동차세|재산세|주민세|면허세|취득세|청약|도약계좌|미래적금|ISA계좌|ISA$|^ISA|IRP|배당금|배당주|원천징수|홈택스|현금영수증|캐시백|페이백/i;
const NOT_MONEY = /채용|관리기|부품|대출도서|도서대출|도서관/;
export const isMoney = (keyword) => MONEY.test(norm(keyword)) && !NOT_MONEY.test(norm(keyword));

/** Never worth a post: pirated or adult pages, flats looked up by name, printed giveaways, a share price (the page answers it with a card). */
const NEVER = /무료(?:티비|TV|다시보기|영화사이트)|무료스트리밍|실시간티비|불법|유출본|토렌트|탈옥|토토|성인|카지노|섯다|바둑이/i;
const FLAT = /(?:자이|힐스테이트|푸르지오|롯데캐슬|아이파크|더샵|래미안|두산위브|서희스타힐스|호반써밋|디에이치|E편한세상|아크로|어퍼하우스|하늘채|데시앙|센트레빌|스위첸|비발디|리버시티|단지|구역|모델하우스|미분양)(?:[가-힣A-Z]{0,8})?$/i;
const GIVEAWAY = /(?:감사패|상패|이글패|판촉물|싸바리박스|제본|대봉투|사원증|답례품|주문제작|현수막|명함제작|스티커제작)/;
const SHARE = /(?:주가|관련주|대장주|주가전망|시세)$/;
export const isNever = (keyword) => [NEVER, FLAT, GIVEAWAY, SHARE].some((rule) => rule.test(norm(keyword)));

/** A year that is over, or a month that is neither this one nor the next. */
export function isPastDate(keyword, now) {
  const today = new Date(now + 9 * 3_600_000);
  const year = today.getUTCFullYear(); const month = today.getUTCMonth() + 1;
  const key = norm(keyword);
  const named = /(?:^|\D)(20\d\d)(?!\d)/.exec(key);
  if (named && Number(named[1]) < year) return true;
  const inMonth = /(?:^|\D)(1[0-2]|[1-9])월(?!급|세|드|남|대|정)/.exec(key);
  if (!inMonth) return false;
  return ![month, month % 12 + 1].includes(Number(inMonth[1]));
}

const ENDINGS = /(?:신청방법|하는법|방법|조건|서류|비용|가격|추천|비교|후기|조회|일정|요금|준비물|신청|시기|자격|절차|기간|대상|예약|이벤트|계산기|계산|납부|개설|순위|종류|할인|뜻|맛집|가는법)+$/;
const YEAR = /(?:20)?[23]\d년|20[23]\d/g;
export const stemOf = (keyword) => { const key = norm(keyword).replace(YEAR, '') || norm(keyword); const stem = key.replace(ENDINGS, ''); return stem.length >= 2 ? stem : key; };

const PLACE = new RegExp(`^(?:${[
  '서울 부산 대구 인천 광주 대전 울산 세종 경기 강원 충북 충남 전북 전남 경북 경남 제주 서귀포 수원 성남 분당 판교 용인 고양 일산 화성 동탄 안산 안양 평택 부천 광명 시흥 군포 의왕 하남 남양주 구리 의정부 양주 동두천 포천 연천 파주 김포 여주 이천 안성 오산 과천 양평 가평',
  '춘천 원주 강릉 동해 태백 속초 삼척 홍천 횡성 영월 평창 대관령 정선 철원 화천 양구 인제 고성 양양 청주 충주 제천 보은 옥천 영동 증평 진천 괴산 음성 단양 천안 공주 보령 아산 서산 논산 계룡 당진 금산 부여 서천 청양 홍성 예산 태안',
  '전주 군산 익산 정읍 남원 김제 완주 진안 무주 장수 임실 순창 고창 부안 목포 여수 순천 나주 광양 담양 곡성 구례 고흥 보성 화순 장흥 강진 해남 영암 무안 함평 영광 장성 완도 진도 신안',
  '포항 경주 김천 안동 구미 영주 영천 상주 문경 경산 군위 의성 청송 영양 영덕 청도 고령 성주 칠곡 예천 봉화 울진 울릉 창원 마산 진해 진주 통영 사천 김해 밀양 거제 양산 의령 함안 창녕 남해 하동 산청 함양 거창 합천',
].join(' ').split(' ').join('|')})`);
/** 안산눈썰매장 -> 눈썰매장. Empty when the word does not begin with a place, or too little is left to tell what it is about. */
export const thingOf = (keyword) => { const stem = stemOf(keyword); const rest = stem.replace(PLACE, ''); return rest !== stem && rest.length >= 3 ? rest : ''; };

const samePrefix = (a, b) => { let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n += 1; return n; };
/** One subject in two spellings or two angles: 연금저축추천 · 연금저축세액공제, ISA계좌 · 중개형ISA계좌. */
export function isSameFamily(one, other) {
  const a = stemOf(one); const b = stemOf(other);
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 3 && long.includes(short)) return true;
  return samePrefix(a, b) >= 4;
}
