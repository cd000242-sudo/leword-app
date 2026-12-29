import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const { createDocMeasurer, worthKeeping } = require('../../../scripts/today-picks-measure');
const { cachedMeasurement } = require('../../../scripts/today-picks-rounds');
const { remember, pruneInventory } = require('../../../scripts/today-picks-inventory');

const NOW = Date.parse('2027-01-26T09:00:00+09:00');
const BEFORE = Date.parse('2027-01-20T09:00:00+09:00');
const keyOf = (word: string) => word.replace(/\s+/g, '');
const setup = (answer: number | null, more: Record<string, unknown> = {}) => {
  const ask = vi.fn(async () => answer);
  const memory: Record<string, any> = {};
  const it2 = createDocMeasurer({ ask, memory, keyOf, ledger: { 가을단풍: [5000, 20270120] }, clock: () => NOW, ...more });
  return { ask, memory, ...it2 };
};

beforeEach(() => { delete process.env['LEWORD_SEARCH_LIMITS_FROM']; });
afterEach(() => { delete process.env['LEWORD_SEARCH_LIMITS_FROM']; });

describe('추천키워드 문서수 — 2027-01-25 부터', () => {
  it('큰 말은 장부의 수를 잰 날짜와 함께 쓰고 네이버를 부르지 않는다(강제 실측도)', async () => {
    const { measure, ask, stats } = setup(200);
    const row = { documentCount: 5000, measuredAt: '2027-01-19T15:00:00.000Z', cached: true };
    expect(await measure({ keyword: '가을 단풍' })).toEqual(row);
    expect(await measure({ keyword: '가을 단풍' }, true)).toEqual(row);
    expect(ask).not.toHaveBeenCalled();
    expect(stats).toMatchObject({ calls: 0, fromLedger: 2 });
  });

  it("'200 이상'은 수로 적지 않고, 답은 받은 것으로 세며, 다시 묻지 않는다", async () => {
    const { measure, ask, memory, stats } = setup(null, { isCapped: () => true });
    expect((await measure({ keyword: '새 말' })).documentCount).toBeNull();
    expect((await measure({ keyword: '새 말' }, true)).documentCount).toBeNull();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(stats).toMatchObject({ calls: 1, successes: 1, capped: 2 });
    expect(worthKeeping(memory['새말'], NOW + 13 * 86_400_000)).toBe(true);
    expect(worthKeeping(memory['새말'], NOW + 15 * 86_400_000)).toBe(false);
  });

  it('실패는 성공으로 세지 않고, 부르는 횟수는 상한에서 멈춘다', async () => {
    const { measure, ask, stats } = setup(null, { liveCalls: 2 });
    for (const keyword of ['가', '나', '다']) await measure({ keyword });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(stats).toMatchObject({ calls: 2, successes: 0, overLimit: 1 });
  });

  it('그 전에는 장부도 상한도 쓰지 않는다', async () => {
    const { measure, ask } = setup(4321, { clock: () => BEFORE, liveCalls: 0 });
    expect(await measure({ keyword: '가을 단풍' })).toMatchObject({ documentCount: 4321, cached: false });
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('다시 잴 수 없는 200 이상의 실측은 180일까지 쓰고, 작은 수는 24시간 · 14일 규칙 그대로다', () => {
    const at = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
    expect(cachedMeasurement({ count: 5000, measuredAt: at(20) }, NOW)?.count).toBe(5000);
    expect(cachedMeasurement({ count: 5000, measuredAt: at(181) }, NOW)).toBeNull();
    expect(cachedMeasurement({ count: 199, measuredAt: at(2) }, NOW)).toBeNull();
    expect(cachedMeasurement({ count: 5000, measuredAt: new Date(BEFORE - 2 * 86_400_000).toISOString() }, BEFORE)).toBeNull();
    const inventory = new Map<string, any>();
    remember(inventory, '큰 말', { documentCount: 5000, measuredAt: at(60), searchVolume: 9000, topic: '경제' });
    remember(inventory, '작은 말', { documentCount: 150, measuredAt: at(60), searchVolume: 9000, topic: '경제' });
    expect([...pruneInventory(inventory, NOW).keys()]).toEqual(['큰말']);
  });
});
