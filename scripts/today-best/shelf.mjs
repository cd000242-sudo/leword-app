/**
 * The shelf: what the search box offers today for a benefit, a tax, a saving plan, an exam, a trip, a plant.
 * 2027-01-02: the recommended board had 5 loan words for 비즈니스·경제 while the search box was full of "2027 기초연금 선정기준액"
 * and "자동차세 연납 할인율". The ad tool is a month behind such words; the search box is not.
 * Names only. Which of them are alive today is decided by the search box and the trend, not by this list.
 */
import { norm } from './words.mjs';

const SCHEMES = [
  '지원금', '설날 지원금', '민생회복지원금', '청년지원금', '소상공인 지원금', '출산지원금', '산후조리원 지원금', '폐업지원금', '창업지원금', '난방비 지원금', '이사비 지원', '조기폐차 지원금', '보청기 지원금',
  '전기차 보조금', '수소차 보조금', '에너지바우처', '농식품바우처', '평생교육바우처', '국민행복카드', '첫만남이용권', '문화누리카드', '스포츠강좌이용권', '국민내일배움카드', '청년문화패스', '온누리상품권', '근로자 휴가지원',
  '부모급여', '아동수당', '육아휴직급여', '출산휴가급여', '배우자 출산휴가', '육아기 근로시간 단축', '아이돌봄서비스', '다자녀 혜택', '신혼부부 혜택',
  '최저임금', '주휴수당', '연차수당', '퇴직금', '실업급여', '국민취업지원제도', '청년일자리도약장려금', '근로장려금', '자녀장려금', '4대보험 요율', '건강보험료', '국민연금', '설 상여금',
  '연말정산', '월세 세액공제', '의료비 세액공제', '신용카드 소득공제', '부양가족 공제', '자동차세 연납', '부가세 신고', '종합소득세', '양도소득세', '증여세', '상속세', '취득세', '재산세', '주민세', '등록면허세', '세금 환급', '국세환급금', '원천징수영수증',
  '청년미래적금', '청년도약계좌', '청년내일저축계좌', 'ISA 계좌', 'IRP', '연금저축', '파킹통장', '정기예금 금리', '적금 금리', '장병내일준비적금', '주택청약',
  '버팀목 전세대출', '디딤돌대출', '신생아 특례대출', '보금자리론', '청년월세지원', '전세보증보험', '햇살론', '새출발기금', '대환대출', '주거급여', 'LH 임대주택', '행복주택',
  '기초연금', '기초생활수급자', '생계급여', '의료급여', '차상위계층', '중위소득', '장애인연금', '노인일자리', '국가장학금', '교육급여', '긴급복지지원',
  '소상공인 정책자금', '소상공인 대출', '노란우산공제', '희망리턴패키지', '두루누리',
  '전기요금', '도시가스 요금', '탄소중립포인트', '통신비 할인', 'K패스', '기후동행카드', '카드포인트 현금화', '휴면예금', '자동차 과태료', '운전면허 갱신',
];

/** The same question for the other topics: what people plan, sit, apply for or look after in a year. The judge decides the topic of each answer. */
const SUBJECTS = [
  '한국사능력검정시험', '컴활 1급', '컴활 2급', '검정고시', '공인중개사 시험일정', '사회복지사 1급', '요양보호사 시험', '간호조무사 시험', '9급 공무원 시험일정', '지방직 공무원', '경찰공무원 시험', '소방공무원 시험', '기사 시험일정', '지게차운전기능사', '전기기사', '산업안전기사', '방송통신대학교', '대학 추가모집', '초등학교 입학 준비물', '중학교 배정', '고등학교 배정', '졸업식 날짜', '개학일', '늘봄학교',
  '토익 시험일정', '토익스피킹', '오픽 시험일정', 'JLPT 접수', 'HSK 시험일정', '일본어 독학', '영어회화 공부', '토플', '아이엘츠',
  '갤럭시 S27', '아이폰 18', '챗GPT', '제미나이', '클로드 AI', '카카오톡 업데이트', '유튜브 프리미엄', '넷플릭스 요금제', '윈도우 11', '노트북 추천', '알뜰폰 요금제', '그래픽카드', '엑셀 함수', '인스타그램',
  '강아지 예방접종', '고양이 예방접종', '강아지 겨울', '강아지 사료', '강아지 중성화', '동물등록', '펫보험', '강아지 먹어도', '고양이 모래', '고양이 사료', '강아지 산책', '노견',
  '분갈이 시기', '다육이 겨울', '몬스테라', '제라늄', '구근 식물', '수경재배', '베란다 텃밭', '주말농장', '감자 심는시기', '씨앗 파종시기', '귀농', '화분 물주기',
  '베스트셀러', '신춘문예', '밀리의서재', '추천도서', '독후감', '필사', '독서모임', '전자책',
  '설연휴 해외여행', '일본 여행', '오사카 여행', '후쿠오카 여행', '삿포로 여행', '다낭 여행', '나트랑 여행', '대만 여행', '방콕 여행', '여권 발급', '비짓재팬웹', '기내 반입', '항공권', '유럽 여행',
  '설 기차표 예매', '설 연휴 고속도로', '겨울 여행지', '2월 여행지', '눈꽃축제', '온천', '국립공원 예약', '휴양림 예약', '제주도 2월', '캠핑장 예약',
  '국가건강검진 대상자', '독감 증상', '대상포진 예방접종', '폐렴구균 예방접종', '위고비', '임플란트 건강보험', '비타민D', '콜레스테롤', '당뇨 식단', '다이어트 식단', '무릎 통증', '감기 빨리 낫는법',
  '어린이집 입소', '유치원 입학', '초등 입학', '임신 초기', '출산 준비물', '이유식', '돌잔치', '결혼 준비', '스드메', '아기 열',
  '자동차 검사', '자동차보험', '전기차', '하이브리드', '타이어 교체', '엔진오일 교체', '중고차', '신차 출시', '운전면허',
  '설날 음식', '떡국', '명절 전', '갈비찜', '잡채', '겨울 제철음식', '굴 요리', '시금치', '에어프라이어', '김장',
  '설날 인사말', '새해 인사말', '졸업 축하', '입학 축하', '승진 축하', '부고 문자', '세배', '차례상', '제사', '결혼식 축의금',
  '프로배구 일정', '프로농구 일정', '마라톤 대회', '러닝', '골프 초보', '축구 국가대표', '필라테스', '수영 초보', 'FA', '스프링캠프',
  '셀프 도배', '곰팡이 제거', '결로', '수도 동파', '보일러 에러', '이사 체크리스트', '입주청소', '욕실 리모델링', '커튼', '정리수납',
  '넷플릭스 1월', '티빙', '쿠팡플레이', '디즈니플러스', '개봉 예정작', '1월 드라마', '뮤지컬', '전시회', '콘서트 일정', '오디션 프로그램',
  '뜨개질', '클래식 기타', '보드게임', '사진 보정', '카메라 추천', '스마트폰 사진', '로블록스', '닌텐도 스위치2', '모바일게임 추천', '게임 쿠폰',
  '겨울 코디', '하객룩', '패딩 세탁', '퍼스널컬러', '탈모 샴푸', '염색', '핸드크림', '선크림',
];

const withYear = (names, year, extra) => names.flatMap((scheme) => [{ scheme, ask: scheme, ...extra }, { scheme, ask: `${year} ${scheme}`, ...extra }]);

/** Each name as it is and with this year; the last two months of a year ask about the next one. */
export function shelfSeeds(now) {
  const today = new Date(now + 9 * 3_600_000);
  const year = today.getUTCFullYear() + (today.getUTCMonth() >= 10 ? 1 : 0);
  return [...withYear(SCHEMES, year, { source: 'box' }), ...withYear(SUBJECTS, year, { source: 'shelf' })];
}

const OTHER_YEAR = (key, now) => { const named = /(?:^|\D)(?:20)?(2\d)년?(?!\d)/.exec(key); return named && Number(named[1]) < new Date(now + 9 * 3_600_000).getUTCFullYear() % 100; };
const NO_POST = /홈페이지|누리집|로그인|고객센터|전화번호|바로가기|어플|앱$|PDF|엑셀|서식|짤|나무위키|디시|더쿠|블라인드|계산기$|모의계산/i;

/**
 * What the search box offered -> words to measure: the name itself and the first offers (the box puts the most searched first), then the ones
 * with this year. "2027년 X", "27년 X", "X 2027" and "X" are one search here, and the plain spelling stays: it is the bigger one
 * (연말정산 기간 102,000 a month, 2027 연말정산 기간 3,000). The answers may come in any order.
 */
export function shelfOffers(answers, now, { plain = 5, dated = 3 } = {}) {
  const year = String(new Date(now + 9 * 3_600_000).getUTCFullYear());
  const isDated = (key) => /(?:^|\D)(?:20)?2\d년?(?!\d)/.test(key) && key.replace(/(?:20)?2\d년?/g, '').length >= 2;
  const byScheme = new Map();
  for (const { scheme, ask = scheme, source = 'box', offers } of [...answers].sort((a, b) => Number(isDated(norm(a.ask ?? a.scheme))) - Number(isDated(norm(b.ask ?? b.scheme))))) {
    const list = byScheme.get(scheme) ?? [];
    for (const keyword of offers ? [ask, ...offers] : []) {
      const key = norm(keyword);
      if (key.length < 4 || key.length > 20 || NO_POST.test(key) || OTHER_YEAR(key, now)) continue;
      const row = { keyword, bare: key.replace(/(?:20)?2\d년?/g, ''), dated: isDated(key) && key.includes(year.slice(2)), source, scheme };
      const same = list.findIndex(({ bare }) => bare === row.bare);
      if (same < 0) list.push(row);
      else if (list[same].dated && !row.dated) list[same] = row;
    }
    byScheme.set(scheme, list);
  }
  return [...byScheme.values()].flatMap((list) => [...list.filter((row) => !row.dated).slice(0, plain), ...list.filter((row) => row.dated).slice(0, dated)])
    .map(({ bare: _, dated: __, ...row }) => row);
}
