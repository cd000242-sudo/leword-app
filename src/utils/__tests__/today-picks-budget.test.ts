import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

const { createTimeBudget } = require('../../../scripts/today-picks-budget');
const root = path.resolve(__dirname, '../../..');
const MIN = 60000;

/** Runs topics that each want `need` minutes and returns when the round ends. */
function play(minutes: number, needs: number[], keep = 100) {
  let clock = 0;
  const budget = createTimeBudget({ minutes, topics: needs.length, keep, now: () => clock });
  const counts = needs.map((need) => {
    budget.startTopic();
    const until = clock + need * MIN;
    let count = 0;
    while (clock < until) { clock += 1100; count += 1; if (budget.spent(count)) break; }
    return count;
  });
  return { minutes: clock / MIN, counts, cut: budget.cutTopics() };
}

describe('추천키워드 회차의 시간 나눠 쓰기', () => {
  it('할 일이 시간보다 많아도 제한 안에 끝나고, 모든 주제가 목록을 채울 만큼은 잰다', () => {
    const round = play(130, Array.from({ length: 32 }, () => 6));
    expect(round.minutes).toBeLessThanOrEqual(131);
    expect(round.counts).toHaveLength(32);
    expect(Math.min(...round.counts)).toBeGreaterThanOrEqual(100);
    expect(round.cut).toBeGreaterThan(0);
  });

  it('시간이 넉넉하면 아무 주제도 줄이지 않는다', () => {
    const round = play(130, Array.from({ length: 32 }, () => 2));
    expect(round.cut).toBe(0);
    expect(round.minutes).toBeLessThan(66);
  });

  it('앞 주제가 일찍 끝나면 남긴 시간을 뒤의 큰 주제가 쓴다', () => {
    const [, , , last] = play(20, [1, 1, 1, 12], 10).counts;
    expect(last).toBeGreaterThan(600);
  });

  it('목록을 못 채운 주제는 시간이 지나도 멈추지 않는다 — 모자란 주제 하나가 회차 전체를 막는다', () => {
    let clock = 0;
    const budget = createTimeBudget({ minutes: 1, topics: 1, keep: 100, now: () => clock });
    budget.startTopic();
    clock = 10 * MIN;
    expect(budget.spent(99)).toBe(false);
    expect(budget.spent(100)).toBe(true);
  });

  it('조회가 통째로 막혀 하나도 못 재면, 여유 10분 뒤에는 멈춰서 이미 잰 값으로 올릴 기회를 남긴다', () => {
    let clock = 0;
    const budget = createTimeBudget({ minutes: 130, topics: 32, keep: 100, now: () => clock });
    budget.startTopic();
    clock = 139 * MIN;
    expect(budget.spent(0)).toBe(false);
    clock = 140 * MIN;
    expect(budget.spent(0)).toBe(true);
  });

  it('시간을 정하지 않으면 예전처럼 끝까지 잰다', () => {
    const budget = createTimeBudget({ topics: 1, keep: 1 });
    budget.startTopic();
    expect(budget.spent(9999)).toBe(false);
  });

  it('정기 회차는 뽑기 시간을 정해 두고, 작업 제한은 앞뒤 단계(약 40분)까지 담는다', () => {
    const workflow = fs.readFileSync(path.join(root, '.github/workflows/today-picks.yml'), 'utf8');
    const picks = workflow.slice(workflow.indexOf('  picks:'));
    const minutes = Number(/--budgetMinutes=(\d+)/.exec(picks)?.[1]);
    expect(minutes).toBeGreaterThan(0);
    expect(Number(/timeout-minutes: (\d+)/.exec(picks)?.[1])).toBeGreaterThanOrEqual(minutes + 40);
  });
});
