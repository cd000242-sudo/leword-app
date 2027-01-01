/**
 * Reads the words the way a member would: can I write a helpful post about this today, and who is it for.
 * Word lists could not do it: flats, shops and brand names rise too, and the ad category files 실업급여 under politics.
 * The reply is an opinion about words, so it carries no numbers and the screen never shows it as a measurement.
 */
import { norm } from './words.mjs';

export const TOPICS = ['문학·책', '영화', '미술·디자인', '공연·전시', '음악', '드라마', '스타·연예인', '만화·애니', '방송', '일상·생각', '육아·결혼', '반려동물', '좋은글·이미지', '패션·미용', '인테리어·DIY', '요리·레시피', '상품리뷰', '원예·재배', '게임', '스포츠', '사진', '자동차', '취미', '국내여행', '세계여행', '맛집', 'IT·컴퓨터', '사회·정치', '건강·의학', '비즈니스·경제', '어학·외국어', '교육·학문'];
export const RULES = '2027-01-02c';
export const BATCH = 45;
const WANT_MAX = 34;

export function judgePrompt(words, today) {
  return [
    `너는 네이버 블로그 편집장이다. 오늘은 ${today} 이다. 아래는 요즘 검색이 늘었거나 곧 늘어날 검색어다.`,
    '초보 블로거가 오늘 이 검색어로 글 한 편을 써서 검색한 사람에게 도움을 줄 수 있는지 하나씩 판단한다.',
    '',
    '[use 를 true 로 하는 것]',
    '- 검색한 사람이 글을 읽어야 풀리는 궁금증이 있다: 방법 · 조건 · 금액 · 기간 · 준비물 · 비교 · 고르는 법 · 가 볼 곳 · 뜻 · 해결.',
    '- 오늘부터 2주 안에 쓸모가 있다.',
    '- 궁금증을 한 가지로 좁혀 말할 수 있다. "이용 정보는", "어떤 작품인가", "어떤가"처럼 막연하게밖에 못 쓰겠으면 false 다.',
    '- 정부 · 지자체가 주는 돈의 이름(민생지원금 · 에너지바우처 등)은 무엇이 확정됐고 누가 받는지 정리하는 글이 도움이 되므로 true 다. 낱말 하나여도 그렇다.',
    '[use 를 false 로 하는 것]',
    '- 이미 지난 날이나 행사(지난 명절 · 지난 시상식 · 끝난 축제).',
    '- 홈페이지 · 로그인 · 매장 · 상호 · 아파트 이름처럼 글이 아니라 그곳을 찾는 말.',
    '- 답이 한 줄로 끝나 네이버가 바로 보여 주는 말(날짜 · 환율 · 날씨 · 주가 · 계산기).',
    '- 낱말 하나라 무엇이 궁금한지 알 수 없는 말(예: 꽃집, 시계, 대상).',
    '- 대출 업체나 상품을 팔려는 말, 성인 · 도박 · 불법, 병의 진단이나 약 처방을 대신하는 말.',
    '',
    `[topic] 글을 올릴 블로그 분야의 번호 하나: ${TOPICS.map((topic, index) => `${index + 1} ${topic}`).join(' / ')}`,
    '- 지원금 · 환급 · 세금 · 연금 · 급여 · 대출 · 적금 · 청약처럼 내 돈이 걸린 말은 비즈니스·경제다. 사회·정치는 정책 논란이나 사건일 때만 쓴다.',
    `[want] 검색한 사람의 궁금증을 쉬운 물음 한 줄로(${WANT_MAX - 4}자 이내). 금액 · 날짜 · 이름처럼 확인하지 않은 사실은 쓰지 않는다.`,
    '[own] 직접 사거나 가거나 써 본 사람이라야 쓸 수 있으면 1(상표 이름이 붙은 물건 · 후기 · 맛집 고르기), 자료를 찾아 쓸 수 있으면 0.',
    '[group] 같은 글 한 편에 담을 수 있는 검색어끼리는 같은 짧은 이름을 쓴다(예: 연금저축추천 · 연금저축세액공제 → 연금저축).',
    '',
    ...words.map((word, index) => `${index + 1}. ${word}`),
    '',
    '모든 번호에 답한다. 설명 없이 JSON 만 출력한다. yes 는 [번호, 분야 번호, "want", "group", own], no 는 번호만:',
    '{"yes":[[1,30,"언제까지 어떻게 내면 되나","자동차세",0]],"no":[2,3]}',
  ].join('\n');
}

/** word key -> { use, topic, want, group, own }. An answer that does not fit the form is left out, so the word is asked about again. */
export function readJudgement(words, parsed) {
  const read = new Map();
  for (const number of Array.isArray(parsed?.no) ? parsed.no : []) if (words[Number(number) - 1]) read.set(norm(words[Number(number) - 1]), { use: false });
  for (const answer of Array.isArray(parsed?.yes) ? parsed.yes : []) {
    const [number, topicNumber, wantText, groupText, own] = Array.isArray(answer) ? answer : [];
    const word = words[Number(number) - 1]; const topic = TOPICS[Number(topicNumber) - 1];
    const want = String(wantText ?? '').replace(/\s+/g, ' ').trim();
    const group = String(groupText ?? '').replace(/\s+/g, ' ').trim();
    // A number in the question would be something nobody checked, unless the word itself carries it.
    const invented = (want.match(/\d+/g) ?? []).some((digits) => !word?.includes(digits));
    if (!word || !topic || want.length < 4 || want.length > WANT_MAX || invented) continue;
    read.set(norm(word), { use: true, topic, want, group: group.slice(0, 20) || word, own: Number(own) === 1 });
  }
  return read;
}
