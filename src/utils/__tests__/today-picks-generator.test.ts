import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { isGoldenSss } from '../grade';

const rounds = require('../../../scripts/today-picks-rounds');
const source = fs.readFileSync(path.resolve(__dirname, '../../../scripts/today-picks.js'), 'utf8');

function harness(documentCount: number | null, cache: Record<string, unknown> = {}, carry: unknown = null, extraArgs: string[] = [], seeds = [{ keyword: '테스트', searchVolume: 1000, source: 'hint' }], keepArg = '--keep=1', goldenBoard: unknown = null, extraFiles: Record<string, string> = {}, overrides: Record<string, unknown> = {}) {
  const files = new Map<string, string>();
  const file = (name: string) => path.resolve(name);
  files.set(file('warehouse.json'), JSON.stringify({ seeds }));
  files.set(file('cache.json'), JSON.stringify(cache));
  if (carry) files.set(file('carry.json'), JSON.stringify(carry));
  if (goldenBoard) files.set(file('golden.json'), JSON.stringify(goldenBoard));
  files.set(file('output.json'), 'LAST_GOOD_OUTPUT');
  for (const [name, value] of Object.entries(extraFiles)) files.set(file(name), value);
  let calls = 0;
  const fakeFs = {
    existsSync: (p: string) => files.has(p),
    readdirSync: (dir: string) => [...files.keys()].filter((p) => path.dirname(p) === path.resolve(dir)).map((p) => path.basename(p)),
    readFileSync: (p: string) => files.get(p),
    writeFileSync: (p: string, value: string) => files.set(p, value),
    mkdirSync: () => {},
    renameSync: (from: string, to: string) => { files.set(to, files.get(from)!); files.delete(from); },
  };
  const fakeRequire: any = (id: string) => {
    for (const [fragment, value] of Object.entries(overrides)) if (id.includes(fragment)) return value;
    if (id === 'fs') return fakeFs;
    if (id === 'path') return path;
    if (id.includes('load-project-env')) return { loadProjectEnv: () => {} };
    if (id.includes('today-picks-rounds')) return rounds;
    if (id.includes('today-picks-measure')) return require('../../../scripts/today-picks-measure');
    if (id.includes('today-picks-budget')) return require('../../../scripts/today-picks-budget');
    if (id.includes('today-picks-selection')) return require('../../../scripts/today-picks-selection');
    if (id.includes('today-picks-expand')) return require('../../../scripts/today-picks-expand');
    if (id.includes('today-picks-inventory')) return require('../../../scripts/today-picks-inventory');
    if (id.includes('today-picks-related')) return require('../../../scripts/today-picks-related');
    if (id.includes('today-picks-rising')) return require('../../../scripts/today-picks-rising');
    if (id.includes('today-picks-reader')) return require('../../../scripts/today-picks-reader');
    if (id.includes('today-picks-niche')) return require('../../../scripts/today-picks-niche');
    if (id.includes('today-picks-volume-history')) return require('../../../scripts/today-picks-volume-history');
    if (id === '../src/utils/grade') return { isGoldenSss };
    if (id.includes('seed-db')) return { topicOfSeed: () => '경제' };
    if (id.includes('naver-blog-topics')) return { NAVER_BLOG_TOPICS: [{ label: '경제' }] };
    if (id.includes('preemption-supply-guards')) return { judgeAnswerCardKeyword: () => ({}), judgeEphemeralKeyword: () => ({}), listedNamesFromSeeds: () => new Set(), isListedName: () => false };
    if (id.includes('naver-blog-api')) return { getNaverBlogDocumentCount: async () => { calls++; return documentCount; } };
    if (id.includes('naver-searchad-api')) return {};
    if (id.includes('money-keywords')) return { bidKey: (s: string) => s, moneyBidOf: () => null, orderGoldenByMoney: (rows: unknown[]) => rows };
    if (id.includes('environment-manager')) return { EnvironmentManager: { getInstance: () => ({ getConfig: () => ({ naverClientId: 'fake', naverClientSecret: 'fake' }) }) } };
    return {};
  };
  const mod = { exports: {} as { main: () => Promise<void> } };
  vm.runInNewContext(source, {
    require: fakeRequire, module: mod, __dirname: path.resolve('scripts'), console: { log: () => {}, error: () => {} },
    setTimeout: (fn: () => void) => fn(),
    process: { argv: ['node', 'today-picks.js', '--warehouse=warehouse.json', '--out=output.json', '--carry=carry.json', '--measurementCache=cache.json', goldenBoard ? '--goldenBoard=golden.json' : '', keepArg, ...extraArgs].filter(Boolean), env: {}, exit: () => {} },
  });
  return { run: () => mod.exports.main(), output: () => files.get(file('output.json'))!, calls: () => calls, file: (name: string) => files.get(file(name))! };
}

describe('추천 생성과 발행 경계', () => {
  it('측정 예산 안에서 검색량이 더 큰 상표명보다 구체적인 문제 해결 검색어를 먼저 잰다',async()=>{
    const seeds=['대형상표명','새브랜드','연금저축해지방법','대출갈아타기조건'].map((keyword,i)=>({ keyword, searchVolume:8000-i*1000, source:'hint' }));
    const h=harness(100,{},null,['--perTopic=3'],seeds,'--keep=3');
    await h.run();
    const rows=JSON.parse(h.output()).topics[0].rows;
    expect(rows.map((r:any)=>r.keyword)).toEqual(['연금저축해지방법','대출갈아타기조건','대형상표명']);
    expect(h.calls()).toBe(3);
  });
  it('다른 업종에 섞인 실물 상품은 해당 분야로 보내며 같은 검색어를 여러 주제에 싣지 않는다',async()=>{
    const topics=['게임','원예·재배','비즈니스·경제','상품리뷰'];
    const overrides={
      'naver-blog-topics':{NAVER_BLOG_TOPICS:topics.map(label=>({label}))},
      'seed-db':{topicOfSeed:(seed:any)=>seed.source?.split(':')[1]||null},
    };
    const seeds=['콜라보콤프레샤','구포국수선물세트','777손톱깎이','777 손톱깎이','게임공략','동백나무물주기','연말정산공제조건']
      .map((keyword,i)=>({keyword,source:'hint:'+topics[i%4],searchVolume:6000-i*100}));
    const h=harness(100,{},null,[],seeds,'--keep=3',null,{},overrides);
    await h.run();
    const groups=JSON.parse(h.output()).topics.map((t:any)=>t.rows.map((r:any)=>r.keyword.replace(/\s/g,'')));
    expect(groups.slice(0,3)).toEqual([['게임공략'],['동백나무물주기'],['연말정산공제조건']]);
    expect(groups[3].sort()).toEqual(['콜라보콤프레샤','구포국수선물세트','777손톱깎이'].sort());
    expect(h.calls()).toBe(6);
  });
  it('동일 회차 캐시의 과거 추이는 복사하지 않고 주제별 기사 방향을 다양하게 고른다',async()=>{
    const now=new Date().toISOString();
    const rows=['신용카드해지방법','신용카드해지조건','국민연금신청방법'].map((keyword,i)=>({
      keyword,searchVolume:6000-i*500,documentCount:500,ratio:12-i,measuredAt:now,volumeTrend:{fromDay:'1999-11-11'}
    }));
    const carry={builtAt:now,topics:[{topic:'경제',rows}]};
    const h=harness(100,{},carry,['--cacheOnly=true'],[],'--keep=3');
    await h.run();
    const shown=JSON.parse(h.output()).topics[0].rows;
    expect(shown.map((r:any)=>r.keyword)).toEqual(['신용카드해지방법','국민연금신청방법','신용카드해지조건']);
    expect(shown.every((r:any)=>!r.volumeTrend)).toBe(true);
    expect(h.calls()).toBe(0);
  });
  it('강제 신규 모드는 오늘 본 후보를 예산 적용 전에 빼고 아래의 새 후보를 찾는다',async()=>{
    const now=new Date().toISOString();
    const carry={builtAt:now,topics:[{topic:'경제',rows:[{keyword:'오늘말',searchVolume:10000,documentCount:10,ratio:1000,measuredAt:now}]}]};
    const h=harness(100,{},carry,['--fresh=true','--perTopic=1'],[{keyword:'오늘말',searchVolume:10000,source:'hint'},{keyword:'신규말',searchVolume:1000,source:'hint'}],'--keep=1');
    await h.run();expect(JSON.parse(h.output()).topics[0].rows.map((r:any)=>r.keyword)).toEqual(['신규말']);
  });
  it('일반 후보로 목표 개수가 차도 신규 황금을 계속 탐색한다',async()=>{
    let calls=0;
    const api={getNaverBlogDocumentCount:async()=>++calls<=4?10000:100};
    const seeds=Array.from({length:8},(_,i)=>({keyword:'신규'+i,searchVolume:1000,source:'hint'}));
    const h=harness(null,{},null,[],seeds,'--keep=2',null,{}, {'naver-blog-api':api});
    await h.run();const rows=JSON.parse(h.output()).topics[0].rows;
    expect(rows.every((r:any)=>r.ratio>=1)).toBe(true);expect(calls).toBeGreaterThan(4);
  });
  it('신규 황금 부족 시 최근 황금을 캐시 대신 다시 실측하고 이전 추천 날짜를 표시한다',async()=>{
    const prior=new Date(Date.now()-86400000).toISOString();
    const measuredAt=new Date(Date.now()-3600000).toISOString();
    const carry={builtAt:prior,topics:[{topic:'경제',rows:[{keyword:'최근황금',searchVolume:2000,documentCount:100,ratio:20,measuredAt}]}]};
    const h=harness(200,{최근황금:{count:100,measuredAt}},carry,[],[{keyword:'새말',searchVolume:1000,source:'hint'}],'--keep=2');
    await h.run();const rows=JSON.parse(h.output()).topics[0].rows;
    expect(h.calls()).toBe(2);
    expect(rows.map((r:any)=>r.keyword)).toEqual(['새말','최근황금']);
    expect(rows[1]).toMatchObject({documentCount:200,freshness:{status:'repeated',lastShownAt:prior}});
  });
  it('제 몫의 시간이 다 되면 더 찾기를 멈추되 목록은 채워 발행한다',async()=>{
    const seeds=Array.from({length:60},(_,i)=>({keyword:`시험낱말${i}`,searchVolume:1000,source:'hint'}));
    const alwaysLate={createTimeBudget:()=>({startTopic:()=>{},spent:(measured:number)=>measured>=10,cutTopics:()=>1})};
    const args=['--perTopic=60','--budgetMinutes=1'];
    const slow=harness(5000,{},null,args,seeds,'--keep=10',null,{},{'today-picks-budget':alwaysLate});
    await slow.run();
    expect(JSON.parse(slow.output()).topics[0].rows).toHaveLength(10);
    expect(slow.calls()).toBeLessThan(20);
    const free=harness(5000,{},null,['--perTopic=60'],seeds,'--keep=10');
    await free.run();
    expect(free.calls()).toBeGreaterThanOrEqual(60);
  });
  it('재측정 결과 황금 조건을 잃은 재추천은 신규 일반 후보보다 앞서지 않는다',async()=>{
    const prior=new Date(Date.now()-86400000).toISOString();
    const carry={builtAt:prior,topics:[{topic:'경제',rows:[{keyword:'지난황금',searchVolume:2000,documentCount:100,ratio:20,measuredAt:prior}]}]};
    const h=harness(10000,{},carry,[],[{keyword:'새말',searchVolume:1000,source:'hint'}],'--keep=1');
    await h.run();expect(JSON.parse(h.output()).topics[0].rows[0].keyword).toBe('새말');
  });
  it('재추천 실측은 API 내부 캐시도 강제로 우회하고 캐시 복구에서는 새로 추천하지 않는다',async()=>{
    const yesterday=new Date(Date.now()-86400000).toISOString();
    const carry={builtAt:yesterday,topics:[{topic:'경제',rows:[{keyword:'재측정',searchVolume:1000,documentCount:100,ratio:10,measuredAt:yesterday}]}]};
    const options:any[]=[];
    const api={getNaverBlogDocumentCount:async(_keyword:string,opts:any)=>{options.push(opts);return 200;}};
    const h=harness(null,{},carry,[],[],'--keep=1',null,{}, {'naver-blog-api':api});
    await h.run();expect(options).toHaveLength(1);expect(options[0].forceFresh).toBe(true);
    const recovery=harness(null,{},carry,['--cacheOnly=true'],[],'--keep=1',null,{}, {'naver-blog-api':api});
    await expect(recovery.run()).rejects.toThrow('직전 발행본');expect(options).toHaveLength(1);
  });
  it('선택한 주제만 보충할 때 다른 주제의 개수를 누락으로 계산하지 않는다',async()=>{
    const carry={builtAt:new Date(Date.now()-9*86400000).toISOString(),topics:[{topic:'경제',rows:[{keyword:'기존'}]},{topic:'영화',rows:Array.from({length:100},(_,i)=>({keyword:'영화'+i}))}]};
    const overrides={'naver-blog-topics':{NAVER_BLOG_TOPICS:[{label:'경제'},{label:'영화'}]}};
    const h=harness(100,{},carry,['--topics=경제'],undefined,'--keep=1',null,{},overrides);
    await h.run();expect(JSON.parse(h.output()).topics.map((t:any)=>t.topic)).toEqual(['경제']);
    const invalid=harness(100,{},null,['--topics=알수없음']);
    await expect(invalid.run()).rejects.toThrow('알 수 없는 추천 주제');expect(invalid.calls()).toBe(0);
  });
  it('얇은 주제의 연관 씨앗을 넓혀도 회차 확장 요청은 384회를 넘지 않는다',async()=>{
    let asked=0;
    const env={EnvironmentManager:{getInstance:()=>({getConfig:()=>({naverClientId:'fake',naverClientSecret:'fake',naverSearchAdAccessLicense:'fake',naverSearchAdSecretKey:'fake'})})}};
    const api={getNaverSearchAdBidPairs:async()=>new Map(),getNaverSearchAdKeywordSuggestions:async()=>{asked++;return [];}};
    const seeds=Array.from({length:400},(_,i)=>({keyword:'씨앗'+i,searchVolume:1000,source:'hint'}));
    const h=harness(null,{},null,['--expandSeeds=400','--perTopic=800'],seeds,'--keep=100',null,{}, {'naver-searchad-api':api,'environment-manager':env});
    await expect(h.run()).rejects.toThrow('직전 발행본');expect(asked).toBe(384);
  });
  it('문서수 조회는 최대 4개씩 진행하며 일반 100개가 차도 후보 예산 안에서 황금을 찾는다',async()=>{
    let active=0,peak=0,calls=0;
    const api={getNaverBlogDocumentCount:async()=>{active++;peak=Math.max(peak,active);calls++;await new Promise(done=>setTimeout(done,1));active--;return 2000;}};
    const seeds=Array.from({length:120},(_,i)=>({keyword:'새후보'+i,searchVolume:1000,source:'hint'}));
    const h=harness(null,{},null,[],seeds,'--keep=100',null,{}, {'naver-blog-api':api});
    await h.run();expect(peak).toBeGreaterThan(1);expect(peak).toBeLessThanOrEqual(4);expect(calls).toBe(120);
    expect(JSON.parse(h.output()).topics[0].rows).toHaveLength(100);
  });
  it('같은 날 일반 100개가 찼어도 새 황금을 찾고 기존 실측은 재사용한다',async()=>{
    const measuredAt=new Date(Date.now()-3600000).toISOString();
    const rows=Array.from({length:100},(_,i)=>({keyword:'기존'+i,searchVolume:1000,documentCount:2000,ratio:0.5,measuredAt}));
    const carry={builtAt:new Date().toISOString(),keep:100,selectionVersion:2,history:{windowDays:7,entries:[]},topics:[{topic:'경제',rows}]};
    const h=harness(300,{},carry,[],[{keyword:'새로운말',searchVolume:2000,source:'hint'}],'--keep=100');
    await h.run();const result=JSON.parse(h.output());
    expect(h.calls()).toBe(1);expect(result.topics[0].rows).toHaveLength(100);expect(result.topics[0].rows[0].keyword).toBe('새로운말');
  });
  it('캐시 복구는 24시간 이내 실측만 게시하고 API를 호출하지 않는다', async () => {
    const fresh=new Date(Date.now()-3600000).toISOString();
    const stale=new Date(Date.now()-25*3600000).toISOString();
    const h=harness(999,{신선:{count:100,measuredAt:fresh},만료:{count:1,measuredAt:stale}},null,['--cacheOnly=true'],[{keyword:'신선',searchVolume:1000,source:'hint'},{keyword:'만료',searchVolume:1000,source:'hint'},{keyword:'미확인',searchVolume:1000,source:'hint'}],'--keep=100');
    await h.run();const result=JSON.parse(h.output());
    expect(h.calls()).toBe(0);
    expect(result.topics[0].rows.map((r:any)=>r.keyword)).toEqual(['신선']);
    expect(result.topics[0].rows[0].measuredAt).toBe(fresh);
    expect(result.topics[0].shortfall).toBe(99);
    expect(result.recovery).toBe('fresh-measurement-cache');
  });
  it('유효한 캐시가 없으면 복구 모드도 직전 발행본을 보존한다', async () => {
    const h=harness(999,{},null,['--cacheOnly=true']);
    await expect(h.run()).rejects.toThrow('직전 발행본');
    expect(h.calls()).toBe(0);expect(h.output()).toBe('LAST_GOOD_OUTPUT');
  });
  it('API 실패 시 직전 파일을 보존한다', async () => {
    const h = harness(null);
    await expect(h.run()).rejects.toThrow('직전 발행본');
    expect(h.output()).toBe('LAST_GOOD_OUTPUT');
  });
  it('재사용 가능한 실측은 네이버를 재호출하지 않고 시각을 보존한다', async () => {
    const measuredAt = new Date(Date.now() - 3600000).toISOString();
    const h = harness(null, { 테스트: { count: 100, measuredAt } });
    await h.run();
    const payload = JSON.parse(h.output());
    expect(h.calls()).toBe(0);
    expect(payload.topics[0].rows[0].measuredAt).toBe(measuredAt);
    expect(payload.measurements.reused).toBe(1);
    expect(payload.round.id).toBe(rounds.roundAt().id);
  });
  it('완료한 동일 회차 재실행은 기존 본문·시각을 그대로 반환한다', async () => {
    const carry = { builtAt: '2026-09-28T00:00:00.000Z', round: rounds.roundAt(), keep:1, selectionVersion:2, history:{windowDays:7,entries:[]}, topics: [{ topic: '경제', rows: [{ keyword: '원본' }] }] };
    const h = harness(null, {}, carry, ['--respectDone=true']);
    await h.run();
    expect(h.calls()).toBe(0);
    expect(JSON.parse(h.output())).toEqual(carry);
  });
  it('기본 생성은 중복 없는 100개이며 7일 이력을 함께 발행한다', async () => {
    const seeds = Array.from({length:120},(_,i)=>({keyword:`후보${i}`,searchVolume:1000,source:'hint'}));
    const h = harness(100,{},null,[],seeds,'');
    await h.run();
    const payload=JSON.parse(h.output());
    expect(payload.keep).toBe(100);
    expect(payload.topics[0].rows).toHaveLength(100);
    expect(payload.novelty).toMatchObject({windowDays:7,newCount:100,repeatedCount:0});
    expect(payload.history.entries).toHaveLength(100);
  });
  it('새 회차가 지난 7일 이력을 이어받는다 — 이력에만 있는 말도 황금이면 재측정 보충하고 표시한다', async () => {
    const oldDate=new Date(Date.now()-2*86400000).toISOString();
    const carry={builtAt:new Date(Date.now()-86400000).toISOString(),topics:[{topic:'경제',rows:[{keyword:'직전말'}]}],history:{windowDays:7,entries:[{keyword:'그제말',lastShownAt:oldDate}]}};
    const h=harness(2000,{},carry,[],[{keyword:'그제말',searchVolume:10000,source:'hint'},{keyword:'새말',searchVolume:1000,source:'hint'}]);
    await h.run();
    const result=JSON.parse(h.output());
    expect(result.topics[0].rows[0].keyword).toBe('그제말');
    expect(result.topics[0].rows[0].freshness).toEqual({status:'repeated',lastShownAt:oldDate});
  });
  it('직전 판 황금과 선점 보드 황금을 먼저 잰다 — 24시간 안 실측은 재사용, 오래된 것은 다시 재고, 황금이 차면 창고 후보는 안 잰다(2026-09-29)', async () => {
    const fresh=new Date(Date.now()-3600000).toISOString();
    const stale=new Date(Date.now()-3*86400000).toISOString();
    // 직전 판은 오늘(KST) 앞 회차 — '1시간 전'으로 두면 자정 직후엔 어제 판이 되어 전날 중복 금지(2026-10-10)에 막힌다
    const carry={builtAt:new Date().toISOString(),topics:[{topic:'경제',rows:[{keyword:'어제황금',searchVolume:3000,documentCount:1000,ratio:3,measuredAt:fresh,depth:1,comp:null,source:'biztp'}]}],history:{windowDays:7,entries:[]}};
    const goldenBoard={publishedAt:stale,rows:[{keyword:'보드황금',topic:'경제',searchVolume:2000,documentCount:500}]};
    const h=harness(400,{},carry,[],[{keyword:'창고말',searchVolume:9000,source:'hint'}],'--keep=2',goldenBoard);
    await h.run();
    const result=JSON.parse(h.output());
    expect(h.calls()).toBe(1); // 보드황금만 다시 잰다(3일 전) — 어제황금은 1시간 전 실측 재사용, 창고말은 황금 2개가 차서 안 잰다
    expect(result.topics[0].rows.map((r:any)=>[r.keyword,r.documentCount,r.source])).toEqual([['보드황금',400,'preemption'],['어제황금',1000,'biztp']]);
    // 2026-10-13: 오늘 앞 회차에 실린 말은 재추천이 아니다(같은 날 회차끼리 이어 싣기) — 어제 이전에 실린 것만 재추천 표시
    expect(result.topics[0].rows[1].freshness.status).toBe('new');
    expect(result.topics[0]).toMatchObject({golden:2,priorGolden:2});
    expect(result.novelty).toMatchObject({windowDays:7,newCount:2,repeatedCount:0});
  });
  // 2026-10-13 재추천 금지 — 모자라면 재추천으로 채우지 않고 목표 미달을 그대로 보인다
  it('후보 부족 시 목표 미달을 숨기지 않는다(재추천으로 채우지 않는다)', async () => {
    // 9일 전 판 — 최근 7일 안이면 재추천 금지(2026-10-13)로 '테스트'가 아예 빠진다
    const carry={builtAt:new Date(Date.now()-9*86400000).toISOString(),topics:[{topic:'경제',rows:[{keyword:'테스트'}]}]};
    const h=harness(100,{},carry,[],undefined,'');
    await h.run();
    const result=JSON.parse(h.output());
    expect(result.topics[0]).toMatchObject({targetCount:100,shortfall:99});
    expect(result.novelty).toMatchObject({windowDays:7,newCount:1,repeatedCount:0});
  });

  // 2026-10-10 사장님 "매일 전날과 중복 없이, 매일 새롭게" · "앱에서 버튼 누르면 알아서 새롭게"
  it('어제 실린 황금은 신규 탐색 후 다시 실측해 보충하고 일자별 기록도 남긴다', async () => {
    const yesterday=new Date(Date.now()-86400000).toISOString();
    const carry={builtAt:yesterday,topics:[{topic:'경제',rows:[{keyword:'어제황금',searchVolume:3000,documentCount:1000,ratio:3,measuredAt:yesterday,depth:1,comp:null,source:'biztp'}]}],history:{windowDays:7,entries:[]}};
    const h=harness(400,{},carry,[],[{keyword:'어제황금',searchVolume:9000,source:'hint'},{keyword:'새말',searchVolume:1000,source:'hint'}],'--keep=2');
    await h.run();
    const result=JSON.parse(h.output());
    expect(result.topics[0].rows.map((r:any)=>r.keyword)).toEqual(['새말','어제황금']);
    expect(result.topics[0].rows[1].freshness).toEqual({status:'repeated',lastShownAt:yesterday});
    const today=new Date(Date.now()+9*3600000).toISOString().slice(0,10);
    expect(result.history.days[today]).toEqual(['새말','어제황금']);
    expect(result.novelty.blockedYesterday).toBe(1);
  });
  it('새 키워드로 다시 올리기(--fresh=true)는 오늘 이미 실린 말까지 빼고 다시 고른다', async () => {
    const now=new Date().toISOString();
    const carry={builtAt:now,topics:[{topic:'경제',rows:[{keyword:'오늘말',searchVolume:3000,documentCount:1000,ratio:3,measuredAt:now,depth:1,comp:null,source:'biztp'}]}],history:{windowDays:7,entries:[]}};
    const seeds=[{keyword:'오늘말',searchVolume:9000,source:'hint'},{keyword:'다른말',searchVolume:1000,source:'hint'}];
    const normal=harness(400,{},carry,[],seeds,'--keep=2');
    await normal.run();
    expect(JSON.parse(normal.output()).topics[0].rows.map((r:any)=>r.keyword)).toContain('오늘말');
    const fresh=harness(400,{},carry,['--fresh=true'],seeds,'--keep=2');
    await fresh.run();
    expect(JSON.parse(fresh.output()).topics[0].rows.map((r:any)=>r.keyword)).toEqual(['다른말']);
  });
  // 2026-10-11 사장님 "황금키워드는 하나도 안 보이네" → "어제만 피하고 그제 황금은 다시"
  it('보관함의 그제·어제 황금은 신규 부족 시 재측정하고 모두 재추천으로 표시한다', async () => {
    const kstDayAgo = (n: number) => new Date(Date.now() + 9 * 3600000 - n * 86400000).toISOString().slice(0, 10);
    const old = new Date(Date.now() - 3 * 86400000).toISOString();
    const yesterday = new Date(Date.now() - 86400000).toISOString();
    const archived = (builtAt: string, keyword: string) => JSON.stringify({ builtAt, topics: [{ topic: '경제', rows: [{ keyword, searchVolume: 2000, documentCount: 500, ratio: 4, measuredAt: builtAt }] }] });
    const carry = { builtAt: yesterday, topics: [{ topic: '경제', rows: [{ keyword: '어제말', searchVolume: 2000, documentCount: 500, ratio: 4, measuredAt: yesterday }] }], history: { windowDays: 7, entries: [] } };
    const files = { [`archive/${kstDayAgo(2)}.json`]: archived(new Date(Date.now() - 2 * 86400000).toISOString(), '그제황금'), [`archive/${kstDayAgo(1)}.json`]: archived(yesterday, '어제말'), 'archive/index.json': '{}' };
    const h = harness(400, {}, carry, ['--archive=archive'], [{ keyword: '창고말', searchVolume: 900, source: 'hint' }], '--keep=3', undefined, files);
    await h.run();
    const result = JSON.parse(h.output());
    const keywords = result.topics[0].rows.map((r: any) => r.keyword);
    expect(keywords).toContain('그제황금');
    expect(keywords).toContain('어제말');
    expect(result.topics[0].rows.find((r:any)=>r.keyword==='그제황금').freshness.status).toBe('repeated');
    expect(result.topics[0].rows.find((r: any) => r.keyword === '그제황금')).toMatchObject({ documentCount: 400, ratio: 5 });
    void old;
  });
  // 2026-10-11 연관어 확장 — 황금이 모자라면 그날 황금(없으면 큰 후보)을 씨앗으로 검색광고 연관어를 받아 문서 수만 잰다
  it('기존 씨앗으로 새 연관어를 먼저 찾고 부족하면 기존 말도 재측정 보충한다',async()=>{
    const asked:string[]=[];
    const env={EnvironmentManager:{getInstance:()=>({getConfig:()=>({naverClientId:'fake',naverClientSecret:'fake',naverSearchAdAccessLicense:'fake',naverSearchAdSecretKey:'fake'})})}};
    const searchad={getNaverSearchAdBidPairs:async()=>new Map(),getNaverSearchAdKeywordSuggestions:async(_cfg:unknown,seed:string)=>{asked.push(seed);return [{keyword:seed+' 일정',totalSearchVolume:3000}];}};
    const carry={builtAt:new Date(Date.now()-86400000).toISOString(),topics:[{topic:'경제',rows:[{keyword:'기존씨앗'}]}]};
    const h=harness(100,{},carry,['--expandSeeds=12','--expandMeasure=300'],[{keyword:'기존씨앗',searchVolume:2000,source:'hint'}],'--keep=100',null,{}, {'naver-searchad-api':searchad,'environment-manager':env});
    await h.run();expect(asked).toEqual(['기존씨앗']);
    expect(JSON.parse(h.output()).topics[0].rows.map((r:any)=>r.keyword)).toEqual(['기존씨앗 일정','기존씨앗']);
  });
  it('연관어 확장(--expandSeeds) — 씨앗 낱말을 담은 연관어를 재서 황금이면 "related" 출처로 싣는다', async () => {
    const asked: string[] = [];
    const searchad = {
      getNaverSearchAdBidPairs: async () => new Map(),
      getNaverSearchAdKeywordSuggestions: async (_cfg: unknown, seed: string) => { asked.push(seed); return [
        { keyword: `${seed} 일정`, totalSearchVolume: 3000 }, { keyword: '엉뚱한말', totalSearchVolume: 9000 }, { keyword: `${seed} 후기`, totalSearchVolume: 200 },
      ]; },
    };
    const env = { EnvironmentManager: { getInstance: () => ({ getConfig: () => ({ naverClientId: 'fake', naverClientSecret: 'fake', naverSearchAdAccessLicense: 'fake', naverSearchAdSecretKey: 'fake' }) }) } };
    const h = harness(1000, {}, null, ['--expandSeeds=2', '--expandMeasure=10'], [{ keyword: '창고씨앗', searchVolume: 900, source: 'hint' }], '--keep=3', undefined, {}, { 'naver-searchad-api': searchad, 'environment-manager': env });
    await h.run();
    const rows = JSON.parse(h.output()).topics[0].rows;
    expect(asked).toEqual(['창고씨앗']);
    expect(rows.map((r: any) => [r.keyword, r.source, r.ratio])).toEqual([['창고씨앗 일정', 'related', 3], ['창고씨앗', 'hint', 0.9]]);
    expect(JSON.parse(h.output()).topics[0].expandedGolden).toBe(1);
  });
  // 2026-10-11 사장님 "황금이 많아야 돼" — 황금 재고(문서 수 14일 기억)의 황금을 다시 재서 싣고, 잰 것은 재고에 남긴다
  it('황금 재고(--inventory)의 황금은 다시 재서 싣고, 이번에 잰 것은 재고에 저장한다', async () => {
    const twoDays = new Date(Date.now() - 2 * 86400000).toISOString();
    const inventory = JSON.stringify({ entries: { 재고황금: { keyword: '재고황금', documentCount: 300, measuredAt: twoDays, searchVolume: 3000, topic: '경제', source: 'hint' } } });
    const h = harness(500, {}, null, ['--inventory=inv/inventory.json'], [{ keyword: '창고말', searchVolume: 900, source: 'hint' }], '--keep=3', undefined, { 'inv/inventory.json': inventory });
    await h.run();
    const rows = JSON.parse(h.output()).topics[0].rows;
    expect(rows.find((r: any) => r.keyword === '재고황금')).toMatchObject({ documentCount: 500, ratio: 6 });
    const saved = JSON.parse(h.file('inv/inventory.json'));
    expect(saved.entries['재고황금'].documentCount).toBe(500);
    expect(saved.entries['창고말']).toMatchObject({ documentCount: 500, topic: '경제' });
  });
  // 2026-11-15 사장님 "대형키워드가 많네. 그럼 있으나 마나야. 니치키워드를 기본으로 잡아줘."
  describe('니치 우선(기본 목록)', () => {
    const docsOf = (table: Record<string, number>, asked: string[] = []) => ({ getNaverBlogDocumentCount: async (keyword: string) => { asked.push(keyword); return table[keyword] ?? 500; } });
    const seed = (keyword: string, searchVolume: number) => ({ keyword, searchVolume, source: 'hint' });
    const topicOf = (h: { output: () => string }) => JSON.parse(h.output()).topics[0];

    it('니치 → 고볼륨 저경쟁 → 일반 → 대형 순으로 싣고, 등급과 모자란 수를 주제에 적는다', async () => {
      const api = docsOf({ 대형황금: 200000, 니치황금: 1000, 일반말: 90000, 고볼륨: 2000 });
      const h = harness(null, {}, null, [], [seed('대형황금', 500000), seed('니치황금', 3000), seed('일반말', 2000), seed('고볼륨', 40000)], '--keep=4', null, {}, { 'naver-blog-api': api });
      await h.run();
      const topic = topicOf(h);
      expect(topic.rows.map((r: any) => [r.keyword, r.tier])).toEqual([['니치황금', 'niche'], ['고볼륨', 'mid'], ['일반말', 'plain'], ['대형황금', 'large']]);
      expect(topic).toMatchObject({ golden: 3, nicheCount: 1, midCount: 1, plainCount: 1, largeCount: 1, nicheShortfall: 2 });
      expect(JSON.parse(h.output()).nichePolicy).toMatchObject({ order: ['niche', 'mid', 'plain', 'large'], nicheMaxVolume: 10000, frontMaxDocs: 10000 });
    });

    it('후보는 검색량 1만 미만부터 잰다 — 큰 말부터 재다가 목표가 차 버리지 않는다', async () => {
      const asked: string[] = [];
      const seeds = [seed('큰A', 100000), seed('큰B', 90000), seed('큰C', 80000), seed('작은3000', 3000), seed('작은2000', 2000), seed('작은1000', 1000)];
      const h = harness(null, {}, null, ['--perTopic=2'], seeds, '--keep=2', null, {}, { 'naver-blog-api': docsOf({}, asked) });
      await h.run();
      expect(asked.sort()).toEqual(['작은2000', '작은3000']);
      expect(topicOf(h).rows.map((r: any) => r.tier)).toEqual(['niche', 'niche']);
    });

    it('이미 잰 황금이 대형뿐이라 목표 개수가 차 있어도 니치를 더 찾는다(재고 황금 대형 2개 → 창고의 니치를 잰다)', async () => {
      const twoDays = new Date(Date.now() - 2 * 86400000).toISOString();
      const entry = (keyword: string) => ({ keyword, documentCount: 100000, measuredAt: twoDays, searchVolume: 300000, topic: '경제', source: 'hint' });
      const inventory = JSON.stringify({ entries: { 큰황금1: entry('큰황금1'), 큰황금2: entry('큰황금2') } });
      const api = docsOf({ 큰황금1: 100000, 큰황금2: 100000, 작은황금: 400 });
      const h = harness(null, {}, null, ['--inventory=inv/inventory.json'], [seed('작은황금', 3000)], '--keep=2', null, { 'inv/inventory.json': inventory }, { 'naver-blog-api': api });
      await h.run();
      expect(topicOf(h).rows.map((r: any) => [r.keyword, r.tier])).toEqual([['작은황금', 'niche'], ['큰황금1', 'large']]);
    });

    it('같은 날 이어 싣기에서도 대형 황금만 목표만큼 찬 주제는 그대로 두지 않고 니치를 찾는다', async () => {
      const measuredAt = new Date(Date.now() - 3600000).toISOString();
      const rows = Array.from({ length: 3 }, (_, i) => ({ keyword: '큰황금' + i, searchVolume: 300000, documentCount: 100000, ratio: 3, measuredAt }));
      const carry = { builtAt: new Date().toISOString(), keep: 3, selectionVersion: 2, history: { windowDays: 7, entries: [] }, topics: [{ topic: '경제', rows }] };
      const h = harness(400, {}, carry, [], [seed('니치씨앗', 3000)], '--keep=3');
      await h.run();
      expect(topicOf(h).rows.map((r: any) => r.keyword)).toEqual(['니치씨앗', '큰황금0', '큰황금1']);
      expect(h.calls()).toBe(1);
    });

    it('연관어는 검색량 1만 미만을 먼저 잰다 — 대형 연관어에 호출을 쓰지 않는다', async () => {
      const asked: string[] = [];
      const searchad = { getNaverSearchAdBidPairs: async () => new Map(), getNaverSearchAdKeywordSuggestions: async (_c: unknown, base: string) => [{ keyword: `${base} 대형`, totalSearchVolume: 90000 }, { keyword: `${base} 소형`, totalSearchVolume: 3000 }] };
      const env = { EnvironmentManager: { getInstance: () => ({ getConfig: () => ({ naverClientId: 'fake', naverClientSecret: 'fake', naverSearchAdAccessLicense: 'fake', naverSearchAdSecretKey: 'fake' }) }) } };
      const h = harness(null, {}, null, ['--expandSeeds=1', '--expandMeasure=1'], [seed('창고씨앗', 900)], '--keep=2', undefined, {}, { 'naver-blog-api': docsOf({}, asked), 'naver-searchad-api': searchad, 'environment-manager': env });
      await h.run();
      expect(asked).toContain('창고씨앗 소형');
      expect(asked).not.toContain('창고씨앗 대형');
    });
  });
  // 2026-11-08 정렬 교체(사장님 승인) — 피크가 다음 달·두 달 뒤인 시즌 씨앗을 먼저, 그 안에서는 최근 12일 오름세 큰 순
  describe('정렬: 시즌 앞 씨앗 + 12일 오름세', () => {
    const kstMonth = new Date(Date.now() + 9 * 3600000).getUTCMonth() + 1;
    const nextMonth = (kstMonth % 12) + 1;
    const volumes = require('../../../scripts/today-picks-volume-history');
    const today = volumes.kstDayNumber(Date.now());
    const historyFile = JSON.stringify({ version: 1, updatedDay: today - 1, entries: { 많이오름: [[today - 14, 500]], 보합: [[today - 14, 2000]] } });
    const seeds = [
      { keyword: '큰일반', searchVolume: 90000, source: 'hint' },
      { keyword: '이번달피크', searchVolume: 70000, source: `month:${kstMonth}` },
      { keyword: '보합', searchVolume: 2000, source: `month:${nextMonth}` },
      { keyword: '많이오름', searchVolume: 1500, source: `month:${nextMonth}` },
    ];
    const keywordsOf = (h: { output: () => string }) => JSON.parse(h.output()).topics[0].rows.map((r: any) => r.keyword);

    it('후보 풀 순서 — 풀이 1칸이면 검색량이 작아도 오름세가 큰 시즌 씨앗이 뽑힌다 (이력이 없으면 검색량 큰 쪽)', async () => {
      const withHistory = harness(100000, {}, null, ['--volumeHistory=history.json', '--perTopic=1'], seeds, '--keep=1', undefined, { 'history.json': historyFile });
      await withHistory.run();
      expect(keywordsOf(withHistory)).toEqual(['많이오름']);
      const noHistory = harness(100000, {}, null, ['--perTopic=1'], seeds, '--keep=1');
      await noHistory.run();
      expect(keywordsOf(noHistory)).toEqual(['보합']);
    });
    it('채움 행 순서 — 시즌 앞(오름세 큰 순) → 나머지(황금비 순). 이번 달 피크는 앞이 아니지만 표시는 그대로 남는다', async () => {
      const h = harness(100000, {}, null, ['--volumeHistory=history.json'], seeds, '--keep=4', undefined, { 'history.json': historyFile });
      await h.run();
      const rows = JSON.parse(h.output()).topics[0].rows;
      expect(rows.map((r: any) => r.keyword)).toEqual(['많이오름', '보합', '큰일반', '이번달피크']);
      expect(rows.find((r: any) => r.keyword === '이번달피크').seasonPeakMonth).toBe(kstMonth);
      expect(rows.find((r: any) => r.keyword === '많이오름').seasonPeakMonth).toBe(nextMonth);
    });
    it('이력 파일이 없거나 깨졌어도 멈추지 않고 시즌 앞 씨앗을 검색량 큰 순으로 먼저 둔다', async () => {
      for (const extra of [{}, { 'history.json': '{깨짐' }]) {
        const h = harness(100000, {}, null, ['--volumeHistory=history.json'], seeds, '--keep=4', undefined, extra);
        await h.run();
        expect(keywordsOf(h)).toEqual(['보합', '많이오름', '큰일반', '이번달피크']);
      }
    });
    it('황금(비율 1+)은 오름세와 무관하게 앞이고 개수도 그대로다', async () => {
      const h = harness(1000, {}, null, ['--volumeHistory=history.json'], seeds, '--keep=2', undefined, { 'history.json': historyFile });
      await h.run();
      const rows = JSON.parse(h.output()).topics[0].rows;
      expect(rows).toHaveLength(2);
      expect(rows.every((r: any) => r.ratio >= 1)).toBe(true);
    });
  });
});
