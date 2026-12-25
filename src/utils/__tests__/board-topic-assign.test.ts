/** Rows below are from the full run of 2026-12-25: they passed the first-page check and were then dropped. */
import * as fs from 'fs';
import * as path from 'path';
import { describe, it, expect } from 'vitest';
import { applyTopics, buildTopicPrompt, readTopicReply, rowsNeedingTopic } from '../board-topic-assign';

const NONE = '주제 선택 안 함';
const rows = [
  { keyword: '34기 영자', topic: NONE, serp: { topTitles: ['"코는 성형한 적 없습니다" 34기 영자, 7주 만에 달라진 얼굴'] } },
  { keyword: '애니 올데프', topic: NONE, serp: { topTitles: ['신세계 올데프 애니 프로필 키 나이'] } },
  { keyword: '애니 올데프', topic: NONE, serp: { topTitles: ['같은 말이 다른 씨앗에서 또 옴'] } },
  { keyword: '대보름 오곡밥', topic: '요리·레시피', serp: { topTitles: ['오곡밥 짓는 법'] } },
  { keyword: '제목 없음', topic: NONE, serp: { topTitles: [] } },
];
const workflow = fs.readFileSync(path.join(__dirname, '../../../.github/workflows/preemption-board.yml'), 'utf8');
const daily = fs.readFileSync(path.join(__dirname, '../../../.github/workflows/preemption-daily.yml'), 'utf8');

describe('주제 정하기', () => {
  it('주제가 떨어진 말만, 한 번씩, 읽을 제목이 있을 때만 묻는다', () => {
    expect(rowsNeedingTopic(rows).map((row) => row.keyword)).toEqual(['34기 영자', '애니 올데프']);
  });

  it('묻는 글에 실제 제목과 32개 주제가 들어간다', () => {
    const prompt = buildTopicPrompt(rowsNeedingTopic(rows));
    expect(prompt).toContain('1. 34기 영자');
    expect(prompt).toContain('신세계 올데프 애니 프로필');
    expect(prompt).toContain('스타·연예인');
    expect(prompt).not.toContain(NONE);
  });

  it('목록에 없는 주제 · 없는 번호 · "없음" 은 버린다', () => {
    const targets = rowsNeedingTopic(rows);
    const picked = readTopicReply(targets, { topics: [
      { n: 1, topic: '연애 예능' }, { n: 2, topic: '스타·연예인' }, { n: 9, topic: '방송' }, { n: 1, topic: '없음' }, null,
    ] });
    expect([...picked]).toEqual([['애니 올데프', '스타·연예인']]);
    expect(readTopicReply(targets, '설명문').size).toBe(0);
  });

  it('정한 말은 겹친 행까지 채우고, 원래 주제가 있던 행과 원본은 그대로 둔다', () => {
    const before = JSON.stringify(rows);
    const next = applyTopics(rows, new Map([['애니 올데프', '스타·연예인'], ['대보름 오곡밥', '취미']]));
    expect(next.map((row) => row.topic)).toEqual([NONE, '스타·연예인', '스타·연예인', '요리·레시피', NONE]);
    expect(JSON.stringify(rows)).toBe(before);
  });
});

describe('회차 배선', () => {
  it('자리 판정 뒤, AI 보강과 발행 앞에서 주제를 정한다', () => {
    const at = (needle: string) => workflow.indexOf(needle);
    expect(at('scripts/assign-board-topics.js')).toBeGreaterThan(at('setup-subscription-agents'));
    expect(at('scripts/assign-board-topics.js')).toBeLessThan(at('scripts/enrich-board.js'));
  });

  it('브라우저를 안 쓰는 회차라 크롬을 받지 않는다 — 회차마다 10분이 갔다(2026-12-25 실측)', () => {
    expect(workflow).toMatch(/^env:\r?\n\s+PUPPETEER_SKIP_DOWNLOAD: 'true'/m);
  });

  it('일일 재검증은 시작하는 순간의 장부를 받는다 — 줄을 서는 동안 옛 장부가 되면 저장이 겹친다', () => {
    const own = daily.slice(daily.indexOf('- uses: actions/checkout@v4'), daily.indexOf('- uses: actions/setup-node@v4'));
    expect(own).toMatch(/ref: main/);
  });
});
