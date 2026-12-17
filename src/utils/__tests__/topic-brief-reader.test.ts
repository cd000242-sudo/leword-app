import { describe, expect, it } from 'vitest';
import {
  BRIEF_FIELDS, buildBriefPrompt, extractDates, pickFactsForPrompt, timingOfFact, toFactCards, validateBriefs, type FactCard,
} from '../topic-briefs';
import { buildTopicBriefReviewPrompt, enrichBriefFacts, reviewTopicBriefs } from '../../main/topic-brief-pipeline';
import { claimIssue, normalizeBriefForDisplay } from '../topic-brief-evidence';
import { validateWritingGuide } from '../topic-brief-guide';

const day = new Date('2026-12-17T00:00:00.000Z');
const card = (id: string, title: string, snippet = '', publishedAt = '2026-12-17T01:00:00Z'): FactCard => ({
  id, title, snippet, field:'생활', link:`https://${id}.test/news`, press:`${id}.test`, dates:[], publishedAt,
});

describe('뉴스 글감의 첫 본문 수집 대상', () => {
  it('KST 회차 날짜만 알아도 점심 기사를 놓치지 않고 다음 날 기사로 과거 회차를 채우지 않는다', () => {
    const noon = card('f1','전철 운행 변경 안내','', '2026-12-17T03:00:00Z');
    const later = { ...noon,id:'f2',publishedAt:'2026-12-17T15:00:00Z',dates:['2026-12-20'] };
    expect(timingOfFact(noon, day)).toBe('NOW');
    expect(pickFactsForPrompt([later,noon,{ ...later,publishedAt:'bad' }],day)).toEqual([noon]);
  });

  it('생활비와 이동에 바로 영향을 주는 조건을 더 최근의 매출 발표보다 먼저 읽고 원자료는 그대로 둔다', () => {
    const announcement = card('f1','역대 최대 매출 기록, 신제품 판매 목표 달성','신기술 개발 부서가 수상했다.', '2026-12-16T23:00:00Z');
    const fare = card('f2','직장인 출퇴근 버스 환승 요금 변경','다음 주부터 적용 대상과 할인 기준이 달라진다.', '2026-12-16T21:00:00Z');
    const input = [announcement, fare];
    expect(pickFactsForPrompt(input,day,1)).toEqual([fare]);
    expect(pickFactsForPrompt(input,day)).toEqual([fare,announcement]);
    expect(input).toEqual([announcement,fare]);
    expect(pickFactsForPrompt(input,day,0)).toEqual([]);
  });

  it('같은 범주의 마감된 신청과 먼 미래 발표보다 오늘 신청할 일정, 이후에도 쓸 기준을 우선한다', () => {
    const apply = card('f1','청년 월세 지원 신청 대상과 마감일','청년 월세 지원은 온라인으로 신청한다.');
    const open = {...apply, dates:['2026-12-20']};
    const ended = {...card('f2','신혼부부 주거비 지원 신청 마감됐다','대상자 모집은 종료됐다.'), dates:['2026-12-15']};
    const far = {...card('f3','경기도민 통행료 할인 지원 신청 방법','할인 대상은 온라인으로 신청한다.'), dates:['2027-10-20']};
    const durable = card('f4','이사 후 전기요금 환급 방법과 대상','전입 전후 적용 기준과 필요한 서류를 안내한다.');
    expect(pickFactsForPrompt([far,ended,durable,open],day,2)).toEqual(expect.arrayContaining([open,durable]));
    expect(pickFactsForPrompt([ended],day)).toEqual([ended]);
  });

  it('같은 사건의 반복 보도를 첫 묶음에 몰지 않고 화제의 구체적인 장면과 별개 독자 질문을 남긴다', () => {
    const copies = Array.from({length:16},(_,i)=>card(`f${i}`,`[속보] 연말 열차 예매 접수 시작, 대상과 예매 일정 안내 ${i}`,'승객은 앱에서 예매할 수 있다.'));
    const scene = card('f17','드라마 결말에서 바뀐 장면, 원작과 어떤 차이?','주인공의 선택과 마지막 장면을 비교한다.');
    const recap = card('f18','유명 연예인 복귀설에 누리꾼 충격','측근의 확인되지 않은 루머가 퍼졌다.');
    const all = [...copies,recap,scene];
    const selected = pickFactsForPrompt(all,day,12);
    expect(selected).toContain(scene);
    expect(selected.indexOf(scene)).toBeLessThan(3);
    expect(pickFactsForPrompt(all,day,48)).toHaveLength(all.length);
    expect(pickFactsForPrompt(all,day,48).indexOf(scene)).toBeLessThan(pickFactsForPrompt(all,day,48).indexOf(recap));
  });

  it('공사를 마친 시설의 신규 예약과 매진 후 추가 예매를 종료된 일정으로 오인하지 않는다', () => {
    const old = card('f1','업체의 신규 사업 발표');
    const ready = card('f2','시립 수영장 보수를 마쳤다','온라인 예약은 내일부터 시작한다.');
    const extra = card('f3','콘서트 예매 취소분 추가 접수','지난 공연 티켓은 매진됐다. 추가 접수는 오늘부터다.');
    const full = card('f4','콘서트 티켓 전석 매진','공연 예매는 종료됐다.');
    expect(pickFactsForPrompt([old,full,ready,extra],day,2)).toEqual(expect.arrayContaining([ready,extra]));
    expect(pickFactsForPrompt([old,full],day,1)).toEqual([old]);
  });

  it('기업 이름과 시상식의 대상을 신청 자격으로 해석하지 않는다', () => {
    const change = card('f1','지하철 요금 발표','', '2026-12-16T04:00:00Z');
    const brand = card('f2','대상·식품업계 실적 발표');
    const prize = card('f3','방송연예대상 후보 공개');
    expect(pickFactsForPrompt([brand,prize,change],day,1)).toEqual([change]);
  });

  it('최근 여러 매체에 등장한 소재를 보되 같은 매체 반복은 화제성 근거로 쓰지 않는다', () => {
    const single = card('f1','청운 미술관 소장품 특별전 일정 공개','', '2026-12-16T22:00:00Z');
    const first = card('f2','새봄 미술관 기획전 특별전 일정 공개','', '2026-12-16T21:00:00Z');
    const second = card('f3','새봄 미술관 기획전 특별전 일정 공개 소식','', '2026-12-16T20:00:00Z');
    expect(pickFactsForPrompt([single,first,second],day,1)).toEqual([first]);
    expect(pickFactsForPrompt([single,first,{...second,press:first.press}],day,1)).toEqual([single]);
  });

  it('더 읽을 수 있는 출처를 동률에서 우선하며 빈 분야도 확인한다', () => {
    const thin = card('f1','서울 무료 통근 버스 운행 시간표');
    const rich = {...card('f2','대전 방학 돌봄 시설 운영 시간표'), newsUrl:'https://n.news.naver.com/mnews/article/001/0012345678'};
    expect(pickFactsForPrompt([thin,rich],day,1)).toEqual([rich]);
    expect(pickFactsForPrompt([],day)).toEqual([]);
  });

  it('뉴스 요청 수를 늘리지 않고 생활과 여가에 실제로 쓰이는 질의도 수집한다', () => {
    const queries = (field: string) => BRIEF_FIELDS.find(item=>item.field===field)!.queries.join(' ');
    expect(BRIEF_FIELDS.flatMap(item=>item.queries).length).toBeLessThanOrEqual(71);
    expect(queries('자동차')).toMatch(/리콜|무상수리/);
    expect(queries('요리·레시피')).toMatch(/보관|조리/);
    expect(queries('방송')).toMatch(/결방|시간 변경/);
    expect(queries('일상·생각')).toMatch(/요금|교통|생활비/);
  });
});

describe('오늘의 독자 질문과 작성 지침', () => {
  it('과거 회고·이미 지난 달·존재하지 않는 날짜를 앞으로 열린 일정으로 부풀리지 않는다', () => {
    const issued = '2026-12-17T00:00:00Z';
    expect(extractDates('이듬해 1월14일부터 정규 편성이 시작됐다.',issued)).toEqual([]);
    expect(extractDates('올해 1월 3일 공개, 지난해 4월 10일 발표, 내년 3월 2일 개막',issued))
      .toEqual(['2025-04-10','2026-01-03','2027-03-02']);
    expect(extractDates('2월 30일, 2027-02-29, 4월 31일과 2028년 2월 29일',issued)).toEqual(['2028-02-29']);
    const [history] = toFactCards([{title:'심슨 가족의 첫 방송을 돌아보니',description:'이듬해 1월14일부터 정규 편성이 시작됐다.',pubDate:issued}],'드라마');
    expect(timingOfFact(history,day)).toBe('NOW');
  });

  it('다음 해에 붙은 연속 일정의 끝 날짜를 발행 월로 되돌리지 않는다', () => {
    expect(extractDates('2027년 3월 13일과 14일 양일간, 예매는 17일 시작',day.toISOString()))
      .toEqual(['2026-12-17','2027-03-13','2027-03-14']);
    expect(extractDates('내년 1월 16일, 23일, 30일 공연',day.toISOString()))
      .toEqual(['2027-01-16','2027-01-23','2027-01-30']);
  });

  it.each(['3일 동안', '3일동안', '3일 뒤', '3일 뒤부터', '3일뒤에', '3일간', '3일 후'])('기간과 상대 시점을 신청일로 승인하지 않는다 (%s)', duration => {
    const description = '내년 1월 17일부터 ' + duration + ' 신청을 받는다.';
    const [fact] = toFactCards([{title:'방학 돌봄터 신청 접수 안내',description,pubDate:day.toISOString()}],'생활');
    expect(fact.dates).toEqual(['2027-01-17']);
    expect(extractDates('공고 후 ' + duration + ' 신청을 받는다.', day.toISOString())).toEqual([]);
    expect(claimIssue('내년 1월 3일 신청을 받는다.',[fact],day)).toContain('근거에 없는 날짜 2027-01-03');
    expect(claimIssue('내년 1월 17일부터 신청을 받는다.',[fact],day)).toBeNull();
  });

  it('실제 연속 일정과 발행 월 날짜는 기간이 함께 나와도 보존한다', () => {
    expect(extractDates('내년 1월 17일부터 20일까지 신청, 3일 뒤 발표. 18일 공고',day.toISOString()))
      .toEqual(['2026-12-18','2027-01-17','2027-01-20']);
    expect(extractDates('내년 1월 17일과 20일 뒤늦게 합류, 3일 동안 진행',day.toISOString()))
      .toEqual(['2027-01-17','2027-01-20']);
  });

  it('한국 기준 월초 기사에 있는 날짜를 제목과 본문 양쪽에서 일관되게 읽는다', async () => {
    const article = toFactCards([{ title:'방학 돌봄터 2일부터 운영 변경', pubDate:'2026-12-31T20:20:00Z',
      link:'https://n.news.naver.com/mnews/article/001/0012345678', description:'변경된 시간을 안내했다.' }],'생활')[0];
    const body = '시립 돌봄터는 방학에 맞춰 2일부터 운영시간을 연장한다. 대상은 지역 맞벌이 가정이다. 방문 전 각 센터 운영 시간과 이용 가능한 지역을 확인하면 된다. 센터별 준비 사항은 홈페이지에서 확인할 수 있다. 시는 현장 수요에 맞게 시설을 늘릴 계획이다.';
    const [rich] = await enrichBriefFacts([article],{fetchImpl:async()=>new Response(`<div id="dic_area">${body}</div>`,{headers:{'content-type':'text/html'}})});
    expect(article.dates).toEqual(['2027-01-02']);
    expect(rich.body).toContain('2일부터');
    expect(rich.dates).toEqual(['2027-01-02']);
    expect(buildBriefPrompt('생활',[rich],new Date('2027-01-01'))).toContain('2027-01-01 발행');
  });

  it('오늘 필요한 답, 흥미와 후속 가치, 검토 범위가 생성과 독립 검토 양쪽에 드러난다', () => {
    const p = buildBriefPrompt('생활',[],day);
    for (const text of ['오늘 달라진 점','다시 찾을','기사량','핵심 질문 하나','문단 번호','작성 방향','500자','한 문장','기사 발행일']) expect(p).toContain(text);
    expect(p).toMatch(/"primaryIntent":"[^"]+\?"/);
    const review = buildTopicBriefReviewPrompt([],[]);
    for (const text of ['질문 밖','필수 조건','문단 번호','누락','추측']) expect(review).toContain(text);
  });
});

const quote = '방학 중 평일에는 돌봄터를 자정까지 운영한다.';
const facts = [card('f83','돌봄터 방학 기간 평일 운영시간',quote, '2026-12-16T23:00:00Z')];
const writingGuide = {version:1,direction:'1. 운영시간 먼저 [f83]. 2) 방학 중 평일에 한정한다. 3문단에서 이용 전 확인할 점을 제시한다.',
  mustInclude:['(1) 평일 운영시간'],avoid:['2. 주말 운영을 단정하지 않기'],seoTitles:[],homeTitles:[],relatedTerms:[],images:[]};
const draft = {title:'방학 돌봄터 평일 몇 시까지 운영하나',timing:'NOW',coreKeyword:'방학 돌봄터',factIds:['f83'],
  primaryIntent:'방학 중 평일 운영시간은?',value:quote,differentiation:'1문단에는 운영시간을 넣는다.',writingGuide,
  editorial:{version:2,status:'supported',summary:quote,audience:'방학에 돌봄이 필요한 가정',angle:'소제목 1. 운영시간',outline:['1) 이용 시간','2) 이용 전 확인'],missing:[],
    answers:[{question:'평일 몇 시까지 운영하나?',answer:quote,factIds:['f83'],excerpts:[{factId:'f83',text:quote}]}]}};
describe('편집 지시와 사실의 숫자를 구별한다', () => {
  it('문단·목차 순서와 인용한 근거 번호는 실제 수치가 아니며 독립 검토를 거쳐야 완료된다', async () => {
    const {ok,dropped} = validateBriefs([draft],facts,'생활',day);
    expect(dropped).toEqual([]);
    expect(ok[0].writingGuide?.direction).toBe(writingGuide.direction);
    expect(ok[0].editorial?.missing).toEqual([]);
    expect(normalizeBriefForDisplay(ok[0]).editorial?.status).toBe('needs_research');
    const [approved] = await reviewTopicBriefs(ok,facts,async ()=>'[{"index":0,"passed":true,"issues":[]}]');
    expect(normalizeBriefForDisplay(approved).editorial?.status).toBe('supported');
    const [failed] = await reviewTopicBriefs(ok,facts,async ()=>'[{"index":0,"passed":false,"issues":["운영 기간 미확인"]}]');
    expect(normalizeBriefForDisplay(failed).editorial?.status).toBe('needs_research');
  });

  it.each(['1. 오후 2시까지 운영한다.','2문단에서 24시간 운영을 설명한다.','[f99] 평일 운영시간','당일 1.5배 할인','소제목 2개를 써라','1. 2월 2일 운영','[f83] 방문객 83명','출처 f83명','소제목 1.5배','2) 인상폭 2%'])('지시문 안에서도 혼동할 수 있는 사실을 검증한다 (%s)',direction=>{
    expect(validateWritingGuide({...writingGuide,direction},facts,day).issues.join(' ')).toMatch(/근거/);
  });

  it('답·제목·독자 대상 숫자에는 기획 메타데이터 예외를 허용하지 않는다', () => {
    expect(claimIssue('1문단에서 설명',facts,day)).toBeTruthy();
    expect(validateBriefs([{...draft,title:'1문단에서 설명한 돌봄터 이용 안내'}],facts,'생활',day).ok).toEqual([]);
    expect(validateWritingGuide({...writingGuide,homeTitles:['방학 돌봄터 1문단에서 본 운영정보']},facts,day,'방학 돌봄터').issues.some(issue=>issue.includes('홈판 제목'))).toBe(true);
    expect(validateBriefs([{...draft,editorial:{...draft.editorial,audience:'2문단 작성자'}}],facts,'생활',day).ok[0]?.editorial?.missing).toContain('독자·구성 설명에 포함된 사실을 확인해야 합니다.');
  });

  it('근거 번호나 문단 순번만 있는 빈 방향은 인정하지 않고 본문 내용이 있는 인용은 인정한다', () => {
    expect(validateWritingGuide({...writingGuide,direction:'1. [f83]'},facts,day).guide?.direction).toBe('');
    const direction = '평일 운영시간 먼저 (f83).';
    expect(validateWritingGuide({...writingGuide,direction},facts,day).guide?.direction).toBe(direction);
  });
});
