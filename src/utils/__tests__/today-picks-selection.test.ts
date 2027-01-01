import { describe, expect, it } from 'vitest';
const { recentHistory, updateHistory, candidatePools, selectRows, completeRound, normalizeKeyword, priorGoldenRows } = require('../../../scripts/today-picks-selection');
const now = Date.parse('2026-09-28T10:30:00Z');
const date = (days: number) => new Date(now - days * 86400000).toISOString();
const row = (keyword: string, ratio = 0.5) => ({ keyword, searchVolume: 2000 * ratio, documentCount: 2000, ratio });
const board = (keywords: string[], days = 1) => ({builtAt:date(days),topics:[{topic:'경제',rows:keywords.map(k=>row(k))}]});

describe('추천키워드 7일 이력과 30개 선정', () => {
 it('재추천 날짜는 KST 7일 경계와 구형 날짜 이력·보관함까지 보존한다',()=>{
  const {selectionHistory}=require('../../../scripts/today-picks-selection');
  const at=Date.parse('2026-11-14T00:30:00Z');
  const history=selectionHistory([{builtAt:'2026-11-14T00:00:00Z',topics:[{rows:[row('오늘')]}],history:{days:{'2026-11-07':['경계말'],'2026-11-06':['만료말']}}},{builtAt:'2026-11-13T07:20:00Z',topics:[{rows:[row('보관말')]}]}],at);
  expect(history.get('경계말')).toBe('2026-11-06T15:00:00.000Z');
  expect(history.get('보관말')).toBe('2026-11-13T07:20:00.000Z');
  expect(history.has('오늘')).toBe(false);expect(history.has('만료말')).toBe(false);
 });
 it('신규 황금 → 재측정한 재추천 황금 → 신규 일반 → 재추천 일반 순으로 선별한다',()=>{
  const history=new Map([['재추천황금',date(1)],['재추천일반',date(2)]]);
  const rows=selectRows([row('재추천황금',100),row('신규황금',2),row('신규일반',0.5),row('재추천일반',0.9)],history,4);
  expect(rows.map((r:any)=>r.keyword)).toEqual(['신규황금','재추천황금','신규일반','재추천일반']);
  expect(rows[1].freshness).toEqual({status:'repeated',lastShownAt:date(1)});
 });
 it('목표 메타데이터만 100이어도 한 주제가 부족하거나 비면 완료가 아니다',()=>{
  const full={round:{id:'now'},keep:100,selectionVersion:2,history:{windowDays:7,entries:[]},topics:[{topic:'경제',rows:Array.from({length:100},(_,i)=>row('경제'+i))}]};
  expect(completeRound(full,'now',100)).toBe(true);
  expect(completeRound({...full,topics:[...full.topics,{topic:'여행',rows:[]}]},'now',100)).toBe(false);
  expect(completeRound({...full,topics:[{topic:'경제',rows:full.topics[0].rows.slice(0,99)}]},'now',100)).toBe(false);
 });
 it('일반 후보는 직전 회차뿐 아니라 두 회차 전 키워드도 기억해 A/B/A 반복을 막는다', () => {
  const previous = {...board(['어제']), history:updateHistory(board(['그제'],2), [], date(2))};
  const history = recentHistory(previous,now);
  expect(selectRows([row('그제',0.9),row('어제',0.8),row('새로운말')],history,1)[0].keyword).toBe('새로운말');
 });
 it('7일 이상 지난 이력과 미래·잘못된 시각은 추천 제외에 쓰지 않는다', () => {
  const history = recentHistory({history:{entries:[{keyword:'지난말',lastShownAt:date(7)},{keyword:'최근말',lastShownAt:date(6)},{keyword:'미래말',lastShownAt:date(-1)},{keyword:'오류말',lastShownAt:'bad'}]}},now);
  expect([...history.keys()]).toEqual(['최근말']);
 });
 it('공백·대소문자·전각만 다른 후보는 한 번만 재고 30개를 고른다', () => {
  const seeds = Array.from({length:40},(_,i)=>row(`후보 ${i}`));
  const pools = candidatePools([row('ＡＢＣ'),row('abc'),row('후보0'),...seeds],new Map(),120);
  expect(normalizeKeyword('Ａ ＢＣ')).toBe('abc');
  const selected = selectRows(pools.fresh,new Map(),30);
  expect(selected).toHaveLength(30);
  expect(new Set(selected.map((r:any)=>normalizeKeyword(r.keyword))).size).toBe(30);
 });
 it('황금은 7일 이력 예외 — 어제 추천한 황금이라도 신규 일반 후보보다 앞에 두고 재추천 표시는 남긴다(사장님 2026-09-29 "황금 비중")', () => {
  const history = recentHistory(board(['재추천']),now);
  const rows = selectRows([row('재추천',50),row('신규',0.1)],history,2);
  expect(rows.map((r:any)=>r.keyword)).toEqual(['재추천','신규']);
  expect(rows[0].freshness).toEqual({status:'repeated',lastShownAt:date(1)});
 });
 it('일반 후보는 신규를 먼저, 부족할 때만 오래전에 추천한 순으로 채우고 실제 마지막 추천일을 표시한다', () => {
  const history = new Map([['최근',date(1)],['오래전',date(5)]]);
  const rows = selectRows([row('최근',0.9),row('오래전',0.8),row('신규')],history,3);
  expect(rows.map((r:any)=>r.keyword)).toEqual(['신규','오래전','최근']);
  expect(rows[1].freshness).toEqual({status:'repeated',lastShownAt:date(5)});
 });
 it('직전 판의 황금과 선점 보드의 황금(비율 1+)을 주제별 선측정 후보로 모은다 — 직전 판이 먼저, 같은 말은 한 번', () => {
  const carried = {builtAt:date(1),topics:[{topic:'경제',rows:[
   {keyword:'어제황금',searchVolume:3000,documentCount:1000,ratio:3,measuredAt:date(1),depth:2,comp:'중간',source:'biztp',money:{value:500}},
   {keyword:'어제채움',searchVolume:3000,documentCount:90000,ratio:0.03,measuredAt:date(1),source:'biztp'},
  ]},{topic:'맛집',rows:[{keyword:'딴주제',searchVolume:3000,documentCount:10,ratio:300,measuredAt:date(1)}]}]};
  const goldenBoard = {publishedAt:date(3),rows:[
   {keyword:'보드황금',topic:'경제',searchVolume:2000,documentCount:500,tier:'golden-ratio'},
   {keyword:'어제 황금',topic:'경제',searchVolume:3000,documentCount:1000},
   {keyword:'보드레드',topic:'경제',searchVolume:2000,documentCount:20000},
   {keyword:'문서수없음',topic:'경제',searchVolume:2000,documentCount:0},
  ]};
  const rows = priorGoldenRows(carried,goldenBoard,'경제',1);
  expect(rows.map((r:any)=>r.keyword)).toEqual(['어제황금','보드황금']);
  expect(rows[0]).toEqual({keyword:'어제황금',searchVolume:3000,documentCount:1000,measuredAt:date(1),depth:2,comp:'중간',source:'biztp'});
  expect(rows[1]).toEqual({keyword:'보드황금',searchVolume:2000,documentCount:500,measuredAt:date(3),depth:null,comp:null,source:'preemption'});
  expect(priorGoldenRows(null,null,'경제',1)).toEqual([]);
 });
 it('발행 이력은 기존 추천일을 보존하고 이번 추천만 현재 시각으로 갱신한다', () => {
  const updated = updateHistory(board(['이전'],1),[row('신규')],date(0));
  // days(날짜별 실린 말, 2026-10-10 전날 중복 금지)가 함께 실린다
  expect(updated).toEqual({windowDays:7,entries:[{keyword:'신규',lastShownAt:date(0)},{keyword:'이전',lastShownAt:date(1)}],days:{'2026-09-28':['신규'],'2026-09-27':['이전']}});
 });
 it('신규 후보와 재추천 후보 예산을 분리해 신규 실측 실패 시 보충할 수 있다', () => {
  const history = recentHistory(board(['기존']),now);
  const pools = candidatePools([...Array.from({length:150},(_,i)=>row(`신규${i}`)),row('기존')],history,120);
  expect(pools.fresh).toHaveLength(120);
  expect(pools.repeated.map((r:any)=>r.keyword)).toEqual(['기존']);
 });
 it('구형 10개 또는 이력 없는 같은 회차는 30개 완료로 처리하지 않는다', () => {
  const old = {...board(['기존']), round:{id:'now'},keep:10};
  expect(completeRound(old,'now',30)).toBe(false);
  expect(completeRound({...old,keep:30},'now',30)).toBe(false);
  const done = {...old,...board(Array.from({length:30},(_,i)=>'완료'+i)),keep:30,selectionVersion:2,history:{windowDays:7,entries:[]}};
  expect(completeRound(done,'now',30)).toBe(true);
  expect(completeRound(done,'next',30)).toBe(false);
 });
 it('워크플로 사전 검사도 구형 회차·통신 실패를 완료로 오인하지 않는다', async () => {
  const {readCompletedRound}=require('../../../scripts/today-picks-done');
  const {roundAt}=require('../../../scripts/today-picks-rounds');
  const old={...board(['기존']),round:roundAt(now),keep:10};
  expect(await readCompletedRound('https://example.com/picks',30,async()=>({ok:true,json:async()=>old}),now)).toBe(false);
  const current={...old,...board(Array.from({length:30},(_,i)=>'완료'+i)),keep:30,selectionVersion:2,history:{windowDays:7,entries:[]}};
  expect(await readCompletedRound('https://example.com/picks',30,async()=>({ok:true,json:async()=>current}),now)).toBe(true);
  expect(await readCompletedRound('https://example.com/picks',30,async()=>{throw new Error('offline')},now)).toBe(false);
 });
});

// 2026-10-10 사장님 "30개인데 전에 추천한 게 또 있으니 오늘도 똑같다고 안 본다 — 매일 전날과 중복 없이, 매일 새롭게".
// 실측: 10/10 저녁 판 956개 중 604개가 전날 판과 겹쳤다(황금 612개 중 602개 = 직전 판 황금을 먼저 다시 싣는 구조).
describe('추천키워드 전날(KST) 중복 금지 · 새로 올리기', () => {
 const { blockedKeywords, shownByDay } = require('../../../scripts/today-picks-selection');
 // 2026-10-10 저녁(KST 19:30) 회차 기준
 const at = '2026-10-10T10:30:00Z';
 it('어제(KST) 어느 회차에든 실린 말은 막고, 오늘 앞 회차에 실린 말은 그대로 둔다(같은 날 회차끼리는 이어 실어도 된다)', () => {
  const carried = {builtAt:'2026-10-10T04:30:00Z',topics:[{topic:'경제',rows:[row('오늘아침말')]}],
   history:{windowDays:7,entries:[],days:{'2026-10-09':['어제저녁말','어제아침말'],'2026-10-08':['그제말']}}};
  const blocked = blockedKeywords(carried, at);
  // 2026-10-13: 어제만이 아니라 최근 7일 — 그제말도 막힌다
  expect([...blocked].sort()).toEqual(['그제말','어제아침말','어제저녁말']);
 });
 it('새로 올리기(fresh)는 오늘 이미 실린 말까지 막는다 — 지금 판과 완전히 다른 말로', () => {
  const carried = {builtAt:'2026-10-10T04:30:00Z',topics:[{topic:'경제',rows:[row('오늘아침말')]}],history:{windowDays:7,entries:[],days:{'2026-10-09':['어제말']}}};
  expect([...blockedKeywords(carried, at, {fresh:true})].sort()).toEqual(['어제말','오늘아침말']);
 });
 it('일자별 기록이 없던 옛 판 — 직전 판이 어제 판이면 그 행을, 이력에서 어제 마지막으로 실린 말을 막는다', () => {
  const carried = {builtAt:'2026-10-09T10:30:00Z',topics:[{topic:'경제',rows:[row('어제저녁말')]}],
   history:{windowDays:7,entries:[{keyword:'어제아침말',lastShownAt:'2026-10-08T21:30:00Z'},{keyword:'그제말',lastShownAt:'2026-10-08T10:30:00Z'}]}};
  expect([...blockedKeywords(carried, at)].sort()).toEqual(['그제말','어제아침말','어제저녁말']);
 });
 it('최근 7일 안(오늘 제외)에 실린 말은 다 막고, 8일 전에 실린 말은 풀린다 — 재추천 없음(2026-10-13)', () => {
  const carried = {builtAt:'2026-10-10T04:30:00Z',topics:[{topic:'경제',rows:[row('오늘아침말')]}],history:{windowDays:7,entries:[],days:{'2026-10-03':['7일전말'],'2026-10-02':['8일전말'],'2026-10-09':['어제말']}}};
  expect([...blockedKeywords(carried, at)].sort()).toEqual(['7일전말','어제말']);
 });
 it('일자별 기록은 오늘 실린 말을 더하고 최근 8일만 남긴다(공개 판에 실려 회차를 넘어간다)', () => {
  const carried = {builtAt:'2026-10-10T04:30:00Z',topics:[{topic:'경제',rows:[row('오늘아침말')]}],history:{windowDays:7,entries:[],days:{'2026-10-09':['어제말'],'2026-10-07':['나흘전말']}}};
  const history = updateHistory(carried,[row('저녁새말')],at);
  // 막을 7일 + 오늘 = 8일치를 남긴다(10/03 ~ 10/10) — 10/07 도 남는다
  expect(history.days).toEqual({'2026-10-10':['오늘아침말','저녁새말'],'2026-10-09':['어제말'],'2026-10-07':['나흘전말']});
  expect(shownByDay({history}).get('2026-10-10').has('저녁새말')).toBe(true);
 });
});

// 2026-10-11 사장님 "황금키워드는 하나도 안 보이네" — 어제 실린 말을 막자 매일 다시 싣던 황금 600여 개가 빠졌다(새 황금 171).
// 결정: 어제만 피하고 그제 이전(7일 안) 황금은 날짜별 보관함에서 꺼내 다시 잰다.
describe('보관함의 지난 황금', () => {
 const { archivedGoldenRows, priorGoldenRows: prior } = require('../../../scripts/today-picks-selection');
 const day = (builtAt: string, rows: any[]) => ({ builtAt, topics: [{ topic: '경제', rows }] });
 it('지난 판들의 그 주제 황금(비율 1+)만, 같은 말은 가장 최근 판 것, 판 시각을 lastShownAt 으로', () => {
  const boards = [
   day('2026-10-08T10:30:00Z', [row('옛황금', 2), row('일반말', 0.4)]),
   day('2026-10-09T10:30:00Z', [{ ...row('옛황금', 3), documentCount: 300 }, row('그제황금', 1.5)]),
  ];
  const got = archivedGoldenRows(boards, '경제', 1);
  expect(got.map((r: any) => [r.keyword, r.documentCount, r.lastShownAt])).toEqual([['옛황금', 300, '2026-10-09T10:30:00Z'], ['그제황금', 2000, '2026-10-09T10:30:00Z']]);
 });
 it('선측정 후보 = 직전 판 황금 + 보관함 황금 + 선점 보드 황금(같은 말은 직전 판 → 보관함 → 보드 순으로 이긴다)', () => {
  const carried = { topics: [{ topic: '경제', rows: [{ ...row('겹침', 2), documentCount: 100, searchVolume: 1000 }] }] };
  const archived = [{ ...row('겹침', 3), documentCount: 50, searchVolume: 1000, lastShownAt: '2026-10-09T10:30:00Z' }, { ...row('보관황금', 2), documentCount: 400, searchVolume: 1000, lastShownAt: '2026-10-09T10:30:00Z' }];
  const got = prior(carried, null, '경제', 1, archived);
  expect(got.map((r: any) => [r.keyword, r.documentCount])).toEqual([['겹침', 100], ['보관황금', 400]]);
 });
});
