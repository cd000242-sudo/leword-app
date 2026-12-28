import { describe, expect, it } from 'vitest';
import { buildAnglePackPrompt, packForCard } from '../homefeed/angle-pack';
import { checkPack, factProblem, keywordOf, titleProblem } from '../homefeed/angle-pack-check';
import { ANGLE_KINDS, PACK_TOPICS, type PackMaterial } from '../homefeed/angle-pack-types';

/** 2026-12-25 사장님 "각도를 틀거나, 제목에 후킹으로 쓸 말과 중요한 내용을 알려 주고, 그걸로 만든 제목을 보여 달라". */
const card: PackMaterial = {
  id: 'c1', keyword: '장원영 가요대전', category: '패션·뷰티', title: '청바지가 흘러내리는 줄.. 장원영 가요대전 로우라이즈 패션',
  posts: [
    { title: '장원영 가요대전 청바지 어디 거', url: 'https://blog.naver.com/a/1', text: '청바지는 제이디드 런던 부츠컷으로 약 28만원이다. 귀걸이는 불가리 세르펜티 바이퍼로 약 1,266만원이다.' },
    { title: '장원영 레드카펫', url: 'https://blog.naver.com/b/2', text: '작년 가요대전에는 산타 콘셉트로 레드카펫에 섰다. 라이브에서 "2027년 내꺼야"라고 말했다. 실버 체인 벨트를 했다.' },
  ],
  news: [{ title: '가요대전 레드카펫', url: 'https://news.example/1', at: '2026-12-24T09:00:00Z', text: '아이브 장원영이 흰색 크롭톱과 청바지 차림으로 24일 레드카펫에 섰다.' }],
  suggestions: ['장원영 귀걸이', '장원영 가요대전 의상'],
};
const facts = (...list: [string, string][]) => list.map(([text, src]) => ({ text, src }));
const answer = () => ({
  topic: '패션·미용',
  seen: '장원영이 골반에 걸친 청바지를 입고 레드카펫에 섰다',
  hooks: [{ word: '귀걸이 1,266만원', text: '귀걸이는 불가리 제품으로 약 1,266만원이다', src: '원문1' }, { word: '실버 체인 벨트', text: '실버 체인 벨트를 했다', src: '원문2' }],
  angles: [
    { kind: '돈과 값', why: '청바지보다 귀걸이가 훨씬 비쌌다', search: '장원영 귀걸이', keyword: '장원영 불가리 귀걸이', photo: '귀걸이가 보이는 옆모습', titles: ['28만원 청바지에 1,266만원 귀걸이.. 장원영이 가요대전에 걸친 것', '장원영 청바지는 28만원, 정작 비싼 건 귀에 있었다'], facts: facts(['청바지는 약 28만원이다', '원문1'], ['귀걸이는 불가리 세르펜티 바이퍼다', '원문1'], ['귀걸이는 약 1,266만원이다', '원문1']) },
    { kind: '예전과 지금', why: '작년과 올해 차림이 정반대다', search: '없는 검색어', keyword: '장원영 산타 콘셉트', photo: '작년 산타 차림과 올해 청바지', titles: ['작년엔 산타였는데.. 올해 장원영은 골반에 걸친 청바지였다'], facts: facts(['작년 가요대전에는 산타 콘셉트로 섰다', '원문2'], ['올해는 흰색 크롭톱과 청바지 차림이었다', '기사1'], ['실버 체인 벨트를 했다', '원문2']) },
  ],
  avoid: ['몸매를 평가하는 제목'],
});

describe('각도 묶음 — 지시문', () => {
  const prompt = buildAnglePackPrompt(card, ['본보기 제목']);
  it('자료마다 표시를 달고, 상위 글이 앞세운 것(실측)과 쓸 수 있는 각도 이름을 준다', () => {
    for (const part of ['[원문1]', '[원문2]', '[기사1]', '(2026-12-24)', '보이는 것(옷, 얼굴, 머리', '장원영 귀걸이, 장원영 가요대전 의상', '- 본보기 제목']) expect(prompt).toContain(part);
    for (const kind of ANGLE_KINDS) expect(prompt).toContain(kind);
  });
  it('노출을 약속하지 않고, 위치 · 건강 짐작과 가벼운 사건 다루기를 막는다', () => {
    expect(prompt).not.toMatch(/보장|무조건 뜬|100%/);
    expect(prompt).toMatch(/임신, 성형, 불화를 짐작/);
    expect(prompt).toMatch(/숨지거나 다친 일/);
  });
});

describe('각도 묶음 — 거르개', () => {
  it('자료로 받쳐진 답은 그대로 통과하고, 사실마다 출처 주소가 붙는다', () => {
    const { pack, dropped } = checkPack(card, answer());
    expect(dropped).toEqual([]);
    expect(pack?.angles.map((a) => [a.kind, a.titles.length, a.search])).toEqual([['돈과 값', 2, '장원영 귀걸이'], ['예전과 지금', 1, '']]);
    expect(pack?.angles[1].facts[1]).toEqual({ text: '올해는 흰색 크롭톱과 청바지 차림이었다', url: 'https://news.example/1' });
    expect(pack?.hooks[0].url).toBe('https://blog.naver.com/a/1');
  });
  it('출처 번호를 잘못 달아도 맞는 자료가 있으면 그 자료로 바로잡고, 어디에도 없으면 버린다', () => {
    const raw = answer();
    raw.angles[0].facts[0].src = '기사1';
    raw.angles[0].facts.push({ text: '팔찌는 약 2,000만원이다', src: '원문1' }, { text: '귀걸이는 약 1,266만원이다', src: '모름' });
    const { pack, dropped } = checkPack(card, raw);
    expect(pack?.angles[0].facts[0].url).toBe('https://blog.naver.com/a/1');
    expect(pack?.angles[0].facts).toHaveLength(3);
    expect(dropped).toEqual(['FACT_NUMBER', 'FACT_SOURCE']);
  });
  it('자료에 없는 숫자 · 따옴표 · 사실을 잡는다', () => {
    const text = card.posts[1].text;
    expect(factProblem('작년에는 산타 콘셉트로 섰다', text)).toBe('');
    expect(factProblem('라이브에서 "2027년 내꺼야"라고 말했다', text)).toBe('');
    expect(factProblem('레드카펫에 3번 섰다', text)).toBe('NUMBER');
    expect(factProblem('"올해가 마지막"이라고 말했다', text)).toBe('QUOTE');
    expect(factProblem('멤버들과 저녁을 먹으며 눈물을 흘렸다', text)).toBe('NOT_IN_SOURCE');
  });
  it('제목 — 빈말 · 없는 숫자 · 원문 베끼기 · 위치 찾기 · 길이를 막고, 하트는 떼고 통과시킨다', () => {
    const support = '장원영 가요대전 청바지 28만원 귀걸이 1,266만원 불가리';
    const why = (title: string) => titleProblem(title, card, support);
    expect(why('28만원 청바지에 1,266만원 귀걸이.. 장원영이 걸친 것')).toBe('');
    expect(why('장원영 청바지가 화제인 이유 총정리해 봤습니다')).toBe('CLICHE');
    expect(why('장원영 귀걸이 3,000만원? 청바지는 28만원이었다')).toBe('NUMBER');
    expect(why('장원영 가요대전 청바지 어디 거 귀걸이')).toBe('LENGTH');
    expect(why('장원영 가요대전 레드카펫 청바지 어디 거였나')).not.toBe('');
    expect(why('장원영 집 주소까지? 청바지 28만원에 산 매장 위치')).toBe('UNSAFE');
    expect(why('장원영 청바지에 다들 난리.. 귀걸이가 더 비쌌다')).toBe('HYPE');
    const raw = answer(); raw.angles[0].titles = ['장원영♥청바지 28만원, 정작 비싼 건 귀에 있었다'];
    expect(checkPack(card, raw).pack?.angles[0].titles).toEqual(['장원영 청바지 28만원, 정작 비싼 건 귀에 있었다']);
  });
  it('제목의 숫자는 그 각도의 사실에 있어야 한다 — 다른 각도에만 있는 숫자는 떨어진다', () => {
    const raw = answer(); raw.angles[1].titles = ['작년엔 산타, 올해는 1,266만원 귀걸이를 한 장원영 청바지'];
    expect(checkPack(card, raw).dropped).toEqual(['TITLE_NUMBER', 'ANGLE_NO_TITLE']);
  });
  it('같은 각도 둘은 하나만, 사실이 셋보다 적은 각도는 버리고, 각도가 둘이 안 되면 묶음을 내지 않는다', () => {
    const raw = answer(); raw.angles[1].kind = '돈과 값';
    expect(checkPack(card, raw)).toMatchObject({ pack: null, dropped: ['ANGLE_KIND'] });
    const thin = answer(); thin.angles[1].facts = thin.angles[1].facts.slice(0, 2);
    expect(checkPack(card, thin).pack).toBeNull();
    for (const broken of [null, undefined, 'x', [], {}, { angles: 'x', hooks: 3 }]) expect(checkPack(card, broken).pack).toBeNull();
  });
});

describe('각도 묶음 — 분야와 찾을 말(2026-12-28)', () => {
  it('분야는 정해 둔 이름 하나만 받고, 고를 수 있는 이름을 지시문에 모두 준다', () => {
    const prompt = buildAnglePackPrompt(card, []);
    for (const topic of PACK_TOPICS) expect(prompt).toContain(topic);
    expect(prompt).toContain('{"topic":"","seen":""');
    expect(checkPack(card, answer()).pack?.topic).toBe('패션·미용');
    for (const topic of ['패션 · 미용', '패션·미용 ']) expect(checkPack(card, { ...answer(), topic }).pack?.topic).toBe('패션·미용');
    for (const topic of ['여행·생활', '', undefined, 3]) expect(checkPack(card, { ...answer(), topic }).pack).toMatchObject({ topic: '' });
  });
  it('각도마다 기사를 찾을 말을 남기고, 자료에 없는 말이 섞이면 비운다', () => {
    expect(checkPack(card, answer()).pack?.angles.map((angle) => angle.keyword)).toEqual(['장원영 불가리 귀걸이', '장원영 산타 콘셉트']);
    const support = '장원영 가요대전 청바지 28만원 불가리 귀걸이 1,266만원';
    expect(keywordOf('장원영 귀걸이 1,266만원', support)).toBe('장원영 귀걸이 1,266만원');
    expect(keywordOf('"장원영" 귀걸이?!', support)).toBe('장원영 귀걸이');
    for (const bad of ['장원영 팔찌', '장원영 귀걸이 3,000만원', '장원영', '', undefined, '장원영 집 주소', '장원영 가요대전 청바지 28만원 불가리 귀걸이 1,266만원']) expect(keywordOf(bad, support)).toBe('');
  });
});

describe('각도 묶음 — 한 장 짓기', () => {
  it('답에서 묶음을 꺼내고 어느 엔진이 지었는지 남긴다', async () => {
    const out = await packForCard(card, async () => ({ reply: `알겠습니다.\n${JSON.stringify(answer())}`, provider: 'claude' }));
    expect(out.provider).toBe('claude');
    expect(out.pack?.angles).toHaveLength(2);
  });
});
