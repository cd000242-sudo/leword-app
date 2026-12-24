/** What sells depends on the day: product words by season, and words that must disappear when their day has passed. */
const lunar = new Intl.DateTimeFormat('en-u-ca-dangi', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric' });
const DAY = 86_400_000;
/** Korean date of `ms` as { year, mmdd } (mmdd = month * 100 + day). */
export function koreanDay(ms) {
  const [year, month, day] = new Date(ms + 9 * 3_600_000).toISOString().slice(0, 10).split('-').map(Number);
  return { year, mmdd: month * 100 + day };
}

/** Days until the next lunar date (Seollal 1/1, Chuseok 8/15), 0 = today. The calendar is computed, never typed in by hand. */
export function daysUntilLunar(month, day, now) {
  for (let ahead = 0; ahead <= 390; ahead += 1) {
    const parts = lunar.formatToParts(new Date(now + ahead * DAY));
    const of = (type) => parts.find((part) => part.type === type)?.value ?? '';
    if (of('month') === String(month) && of('day') === String(day)) return ahead;
  }
  return null;
}

/** `from`/`to` are mmdd and may wrap over New Year; `lunar` seasons run from `lead` days before to 2 days before the feast. */
const SEASONS = [
  { id: '크리스마스', from: 1110, to: 1222, only: /크리스마스|성탄|산타|트리장식/, nouns: ['크리스마스트리', '크리스마스선물', '크리스마스조명', '어드벤트캘린더', '산타복'] },
  { id: '연말', from: 1201, to: 1231, only: /연말|송년|탁상달력|\d{4}다이어리/, nouns: ['탁상달력', '다이어리', '연말선물', '와인잔', '홈파티용품'] },
  { id: '새해', from: 1226, to: 120, nouns: ['다이어리', '가계부', '실내자전거', '체중계', '단백질쉐이크'] },
  { id: '설', lunar: [1, 1], lead: 35, only: /설날|설선물|설명절|떡국/, nouns: ['설선물세트', '한우선물세트', '과일선물세트', '홍삼선물세트', '떡국떡', '제기세트', '아동한복'] },
  { id: '졸업·입학', from: 105, to: 305, only: /졸업|입학|신학기|새학기/, nouns: ['졸업식꽃다발', '초등책가방', '입학선물', '대학생노트북', '학생의자', '실내화'] },
  { id: '밸런타인', from: 120, to: 212, only: /발렌타인|밸런타인/, nouns: ['발렌타인초콜릿', '수제초콜릿만들기세트', '남자친구선물'] },
  { id: '화이트데이', from: 220, to: 312, only: /화이트데이/, nouns: ['화이트데이선물', '여자친구선물', '사탕선물세트'] },
  { id: '봄', from: 301, to: 510, nouns: ['공기청정기', '바람막이', '등산화', '캠핑의자', '원터치텐트', '선크림', '자전거'] },
  { id: '가정의 달', from: 405, to: 514, only: /어린이날|어버이날|스승의날|카네이션/, nouns: ['어린이날선물', '어버이날선물', '카네이션', '안마기', '효도화', '레고'] },
  { id: '여름', from: 510, to: 820, only: /휴대용선풍기|넥쿨러|쿨매트|물놀이|수영복|냉풍기/, nouns: ['선풍기', '서큘레이터', '창문형에어컨', '쿨매트', '휴대용선풍기', '수영복', '아이스박스', '모기퇴치기'] },
  { id: '장마', from: 605, to: 725, only: /장마|레인부츠|장화/, nouns: ['제습기', '레인부츠', '장화', '우비', '빨래건조기', '곰팡이제거제'] },
  { id: '추석', lunar: [8, 15], lead: 35, only: /추석|한가위|송편/, nouns: ['추석선물세트', '한우선물세트', '과일선물세트', '제기세트', '송편', '전기그릴'] },
  { id: '김장', from: 1015, to: 1210, only: /김장|절임배추/, nouns: ['절임배추', '김장매트', '김치냉장고', '김치통', '고무장갑'] },
  { id: '겨울', from: 1015, to: 215, only: /방한|핫팩|스키|보드복|스노우체인|아이젠|난방텐트|손난로|방풍비닐|겨울/, nouns: ['가습기', '가열식가습기', '전기요', '온수매트', '온풍기', '핫팩', '난방텐트', '문풍지', '방풍비닐', '방한부츠', '롱패딩', '기모바지', '보온도시락', '아이젠', '스노우체인', '스키장갑', '손난로'] },
];

function isOn(season, now) {
  if (season.lunar) {
    const left = daysUntilLunar(...season.lunar, now);
    return left !== null && left >= 2 && left <= season.lead;
  }
  const { mmdd } = koreanDay(now);
  return season.from <= season.to ? mmdd >= season.from && mmdd <= season.to : mmdd >= season.from || mmdd <= season.to;
}

/** Seasons of today with their product words. */
export const seasonsNow = (now) => SEASONS.filter((season) => isOn(season, now)).map(({ id, nouns }) => ({ id, nouns: [...nouns] }));

/** The season a search belongs to: its name when it is on, 'over' when only seasons that are off own the word, null otherwise. */
export function seasonOf(keyword, now) {
  const flat = String(keyword ?? '').replace(/\s/g, '');
  // A year that has passed ("2025다이어리"), but not a size such as 2000ml.
  const year = Number(flat.match(/(?<!\d)(202\d)(?![\dmlwg])/i)?.[1]);
  if (year && year < koreanDay(now).year) return 'over';
  const owners = SEASONS.filter((season) => season.only?.test(flat));
  if (!owners.length) return null;
  return owners.find((season) => isOn(season, now))?.id ?? 'over';
}
