import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { describe, expect, it, vi } from 'vitest';
import * as briefs from '../topic-briefs';
import { tryExtractJson } from '../agent-cli/parse';
import { runWithAnyAgent, AllAgentsFailedError } from '../agent-cli/runAny';
import { sanitizeUserVisibleError } from '../agent-cli/userVisibleError';
import { requireJsonArray } from '../agent-cli/replyValidators';
import * as inventory from '../../main/topic-brief-inventory';
import { buildTopicBriefPolicy } from '../topic-brief-policy';

// 뉴스 수집기(2026-11-15) — 스크립트가 vm 안에서 허용된 require 만 쓰므로 실제 모듈을 그대로 넘긴다.
const newsFetcherModule = require('../../../scripts/topic-briefs-news.cjs');

const DAY = new Date('2026-09-13T06:00:00.000Z');
const draft = { title: '가을 건강 관리 준비할 사항', timing: 'NOW', coreKeyword: '가을 건강', keywords: ['가을 건강'], factIds: ['f1'], value: '가을 건강 관리 안내', primaryIntent: '건강 관리', types: ['가이드형'] };
const facts = ['f1', 'f2'].map((id) => ({ id, field: '건강', title: '가을 건강 관리 안내', snippet: '', press: 'example.test', link: `https://example.test/${id}`, publishedAt: '2026-09-12T00:00:00.000Z', dates: [] }));

// 검색어·의도를 모두 다르게 — 창고 회차와 같은 근거 링크+의도면 이번 글감이 중복(eventKey)으로 걸러진다.
const shelfRound = (day: string, slot: string, keyword: string) => ({ day, slot, builtAt: `${day}T03:00:00.000Z`, briefs: [{ ...draft, title: `${keyword} 정리`, field: '건강', coreKeyword: keyword, keywords: [keyword], primaryIntent: `${keyword} 안내`, facts }] });

async function runScript(options: { previousCount?: number; fail?: boolean; noFacts?: boolean; claudeProse?: boolean; shelf?: boolean; provider?: string; appPublished?: boolean; board?: object; manual?: boolean } = {}) {
  const writes = vi.fn();
  const exit = vi.fn();
  const errors = vi.fn();
  const news = vi.fn(async () => ({ ok: true, json: async () => ({ items: [] }) }));
  const claude = vi.fn(async () => { if (options.claudeProse) return '요청하신 글감은 다음과 같습니다.'; throw new Error('weekly limit'); });
  const codex = vi.fn(async () => { throw new Error('not_installed'); });
  const gemini = vi.fn(async () => { if (options.fail) throw new Error('503 unavailable'); return JSON.stringify([draft]); });
  const createChain = vi.fn(() => [{ provider: 'claude', run: claude }, { provider: 'codex', run: codex }, { provider: 'gemini', run: gemini }]);
  const previous = options.board || (options.shelf
    // 7일 창고: 8일 전 회차는 버리고, 3일 전 회차는 남는다. 오늘(09-13) 회차는 아직 없다.
    ? { rounds: [shelfRound('2026-09-05', '오후', '여덟날전 검색어'), shelfRound('2026-09-10', '오후', '사흘전 검색어')] }
    : options.previousCount == null ? null : { rounds: [{ slot: '아침', builtAt: DAY.toISOString(), briefs: Array.from({length:options.previousCount || 0}, (_, i) => ({...draft,field:'건강',coreKeyword:'기존 검색어 '+i,facts})) }] });
  if (previous && 'rounds' in previous && options.appPublished) Object.assign(previous, { publicationSource: 'app', day: '2026-09-13', slot: '아침', builtAt: DAY.toISOString(), briefs: (previous.rounds as { briefs: unknown[] }[])[0].briefs });
  const mocks: Record<string, unknown> = {
    'ts-node/register/transpile-only': {},
    './load-project-env': { loadProjectEnv() {} },
    fs: { existsSync: () => !!previous, readFileSync: () => JSON.stringify(previous), mkdirSync() {}, writeFileSync: writes },
    path,
    '../src/utils/topic-briefs': { ...briefs, kstToday: (date?: Date) => date ? briefs.kstToday(date) : options.board && 'day' in options.board && options.board.day === '2026-09-14' ? new Date('2026-09-14T05:00:00Z') : DAY,
      scheduledRound: () => ({ day: '2026-09-13', slot: '아침' }),
      BRIEF_FIELDS: [{ field: '건강', queries: ['건강'] }], toFactCards: () => options.noFacts ? [] : facts },
    '../src/utils/naver-api-hub': { naverApiFetch: news },
    './topic-briefs-news.cjs': newsFetcherModule,
    '../src/utils/environment-manager': { EnvironmentManager: { getInstance: () => ({ getConfig: () => ({ naverClientId: 'fixture-id', naverClientSecret: 'fixture-secret' }) }) } },
    '../src/utils/agent-cli/defaultChain': { createDefaultAgentChain: createChain },
    '../src/utils/agent-cli/runAny': { runWithAnyAgent, AllAgentsFailedError },
    '../src/utils/agent-cli/userVisibleError': { sanitizeUserVisibleError },
    '../src/utils/agent-cli/parse': { tryExtractJson },
    // 폴백 체인 답 검사(2026-09-15) — 글감이 JSON 배열이 아니면 다음 엔진으로 넘긴다.
    '../src/utils/agent-cli/replyValidators': { requireJsonArray },
    '../src/utils/naver-searchad-api': {},
    // 기본 가중치는 17분야 전부(2026-09-29) — 건강만 남기고 모두 0으로 끈다.
    '../src/utils/topic-brief-policy': { buildTopicBriefPolicy: () => buildTopicBriefPolicy({weights:{...Object.fromEntries(briefs.BRIEF_FIELDS.map(({ field }) => [field, 0])),'건강':1},mainCategories:['건강']}) },
    '../src/main/topic-brief-inventory': { ...inventory, generateBriefInventory: (options: any) => inventory.generateBriefInventory({...options,goal:1,maxRefillRounds:0}) },
    '../src/main/topic-brief-metrics': { measureBriefDocumentCounts: async (rows: unknown) => rows, measureBriefSearchVolumes: async (rows: unknown) => ({briefs:rows,volumes:new Map(),evidenceByKeyword:new Map()}) },
    '../src/main/topic-brief-pipeline': {
      enrichBriefFacts: async (cards: unknown) => cards,
      reviewTopicBriefs: async (rows: unknown) => rows,
      normalizeBriefBoard: (board: unknown) => board,
    },
  };
  const script = fs.readFileSync(path.resolve(__dirname, '../../../scripts/topic-briefs.js'), 'utf8');
  await vm.runInNewContext(script, {
    URL,
    require: (name: string) => { if (!(name in mocks)) throw new Error(`Unexpected dependency: ${name}`); return mocks[name]; },
    process: { argv: ['node', 'script', '--serp=none', '--carry=previous.json', '--skipIfSlotDone=' + !options.manual, ...(options.provider ? [`--provider=${options.provider}`] : [])], env: {}, exit },
    console: { log() {}, error: errors },
    setTimeout: (done: () => void) => { done(); return 0; },
  });
  return { writes, exit, news, claude, codex, gemini, errors, createChain };
}

describe('오늘의 글감 발행 경로', () => {
  const morning = shelfRound('2026-09-13', '아침', '아침 글감');
  const evening = { ...shelfRound('2026-09-13', '저녁', '저녁 글감'), builtAt: '2026-09-13T09:00:00Z' };
  const recoveredBoard = { ...evening, publicationSource: 'app', rounds: [morning, evening] };
  it('늦은 예약은 앱이 이미 공개한 아침 회차와 다음 날짜의 정상 공개판을 보호한다', async () => {
    for (const board of [recoveredBoard, shelfRound('2026-09-14', '아침', '다음 날')]) {
      const r = await runScript({ board });
      expect(r.news).not.toHaveBeenCalled();
      expect(r.createChain).not.toHaveBeenCalled();
      expect(r.exit).not.toHaveBeenCalledWith(1);
      expect(r.writes).not.toHaveBeenCalled();
    }
  });
  it('빈 회차, 잘못된 자료, 수동 재생성은 비용 단계에 정상 진입한다', async () => {
    for (const broken of [{ ...morning, briefs: [] }, { ...morning, builtAt: '2099-01-01' },
      { ...morning, briefs: [{ ...draft, facts: [] }] }, { ...morning, day: '2026-09-12' },
      { ...morning, builtAt:'2026-09-11T03:00:00Z' }, { ...morning, briefs:[{ ...draft, facts:[{link:'https://'}] }] }]) {
      const r = await runScript({ board: { ...recoveredBoard, rounds: [broken, evening] } });
      expect(r.news).toHaveBeenCalled();
    }
    expect((await runScript({ board: recoveredBoard, manual: true })).news).toHaveBeenCalled();
  });
  it('빠진 아침 회차를 보충할 때 최신 저녁판과 공개 시각은 유지한다', async () => {
    const r = await runScript({ board: { ...recoveredBoard, rounds:[evening] } });
    expect(r.writes).toHaveBeenCalledOnce();
    const saved = JSON.parse(r.writes.mock.calls[0][1]);
    expect(saved).toMatchObject({ ...evening, publicationSource:'app' });
    expect(saved.rounds.map((round: any) => round.slot)).toEqual(['아침','저녁']);
  });
  it('does not rerun hosted AI after an operator app publishes a nonempty partial edition', async () => {
    const recovered = await runScript({ previousCount: 33, appPublished: true });
    expect(recovered.news).not.toHaveBeenCalled();
    expect(recovered.writes).not.toHaveBeenCalled();
    const empty = await runScript({ previousCount: 0, appPublished: true });
    expect(empty.news).toHaveBeenCalled();
  });
  it('passes an explicit Codex preference into the shared fallback chain', async () => {
    const result = await runScript({ provider: 'codex' });
    expect(result.createChain).toHaveBeenCalledWith({ claudeModel: 'opus', preferredProvider: 'codex' });
    const invalid = await runScript({ provider: '../x' });
    expect(invalid.news).not.toHaveBeenCalled();
    expect(invalid.exit).toHaveBeenCalledWith(1);
  });
  it('이미 게시된 0건 회차를 재시도하고 Gemini가 생성한 글감을 게시한다', async () => {
    const result = await runScript({ previousCount: 0 });
    expect(result.claude).toHaveBeenCalledTimes(2);
    expect(result.codex).toHaveBeenCalledTimes(2);
    expect(result.gemini).toHaveBeenCalledTimes(2);
    expect(result.writes).toHaveBeenCalledOnce();
    expect(JSON.parse(result.writes.mock.calls[0][1]).counts.briefs).toBe(1);
    expect(result.exit).toHaveBeenCalledWith(0);
  });
  it('클로드가 글감 대신 설명문을 내면 다음 엔진의 JSON 글감을 게시한다 — 폴백 체인 답 검사', async () => {
    const result = await runScript({ previousCount: 0, claudeProse: true });
    expect(result.claude).toHaveBeenCalledTimes(2);
    expect(result.gemini).toHaveBeenCalledTimes(2);
    expect(result.writes).toHaveBeenCalledOnce();
    expect(JSON.parse(result.writes.mock.calls[0][1]).counts.briefs).toBe(1);
  });
  it('목표(60개) 이상 게시된 회차는 API를 다시 호출하지 않는다', async () => {
    const result = await runScript({ previousCount: 60 });
    expect(result.news).not.toHaveBeenCalled();
    expect(result.gemini).not.toHaveBeenCalled();
    expect(result.writes).not.toHaveBeenCalled();
  });
  it('7일 창고 — 지난 회차를 날짜별로 쌓고 8일 지난 회차는 버리며 이번 회차에 day 를 적는다(2026-09-29)', async () => {
    const result = await runScript({ shelf: true });
    expect(result.writes).toHaveBeenCalledOnce();
    const written = JSON.parse(result.writes.mock.calls[0][1]);
    expect(written.day).toBe('2026-09-13');
    expect(written.shelfDays).toBe(7);
    expect(written.rounds.map((r: any) => [r.day, r.briefs.map((b: any) => b.coreKeyword)])).toEqual([
      ['2026-09-10', ['사흘전 검색어']],
      ['2026-09-13', ['가을 건강']],
    ]);
    expect(result.writes.mock.calls[0][1]).not.toContain('\n'); // 들여쓰기 없는 compact JSON
  });
  it.each([{ fail: true }, { noFacts: true }])('생성할 수 없으면 실패하고 기존 게시본을 덮어쓰지 않는다: %j', async (options) => {
    const result = await runScript(options);
    expect(result.exit).toHaveBeenCalledWith(1);
    expect(result.writes).not.toHaveBeenCalled();
  });
  it('keeps every provider failure in private diagnostics instead of reporting missing evidence', async () => {
    const result = await runScript({ fail: true });
    const messages = result.errors.mock.calls.flat().join('\n');
    expect(messages).toContain('claude: weekly limit');
    expect(messages).toContain('codex: not_installed');
    expect(messages).toContain('gemini: 503 unavailable');
    expect(messages).not.toContain('근거 부족 또는 검증·중복 제거 후 후보 없음');
    expect(result.writes).not.toHaveBeenCalled();
  });
});
