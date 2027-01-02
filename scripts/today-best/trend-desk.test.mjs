import assert from 'node:assert/strict';
import test from 'node:test';
import { trendDesk } from './trend-desk.mjs';

const KEYS = { hubId: 'a', hubKey: 'b', hubBase: 'https://hub.test', openId: 'c', openSecret: 'd' };
const GOOD = { status: 200, text: JSON.stringify({ results: [{ title: '가', data: [] }] }) };
const PASSING = { status: 400, text: '{"error":{"errorCode":500,"message":"검색 트렌드 API 호출 오류"}}' };
const USED_UP = { status: 429, text: '{"errorMessage":"{count/quota=1000/1000} : Query limit exceeded.","errorCode":"010"}' };
const isHub = (url) => url.startsWith('https://hub.test');

test('an error that passes is asked again, even when the other road is used up (the round of 2027-01-02)', async () => {
  let hub = 0;
  const desk = trendDesk(KEYS, { rest: 0, askOne: async (url) => { if (!isHub(url)) return USED_UP; hub += 1; return hub <= 12 ? PASSING : GOOD; } });
  const answers = await Promise.all([1, 2, 3, 4].map(async () => { const all = []; for (let i = 0; i < 3; i += 1) all.push(await desk.question('{}')); return all; }));
  assert.equal(desk.isOpen(), true);
  assert.ok(answers.every((all) => all.at(-1)?.length === 1), 'every worker gets an answer once the hub is back');
});

test('the shared open API is asked only after the hub gave nothing, and never more than its part', async () => {
  let open = 0;
  const desk = trendDesk({ ...KEYS, hubId: '' }, { rest: 0, askOne: async () => { open += 1; return PASSING; } });
  for (let i = 0; i < 60; i += 1) await desk.question('{}');
  assert.equal(open, 100);
  assert.equal(desk.isOpen(), false);
  const roads = [];
  await trendDesk(KEYS, { rest: 0, askOne: async (url) => { roads.push(isHub(url)); return GOOD; } }).question('{}');
  assert.deepEqual(roads, [true]);
});

test('a closed road is not asked twice, and a round stops at its time', async () => {
  const urls = [];
  const desk = trendDesk(KEYS, { rest: 0, askOne: async (url) => { urls.push(isHub(url)); return isHub(url) ? { status: 403, text: '' } : USED_UP; } });
  assert.equal(await desk.question('{}'), null);
  assert.equal(await desk.question('{}'), null);
  assert.deepEqual(urls, [true, false]);
  assert.equal(desk.isOpen(), false);
  assert.match(desk.refusals(), /hub 403 x1, open 429 x1/);
  assert.equal(trendDesk(KEYS, { until: Date.now() - 1 }).isOpen(), false);
});

test('"too fast" is waited out, it does not close the road', async () => {
  let asked = 0;
  const desk = trendDesk(KEYS, { rest: 0, askOne: async () => { asked += 1; return asked === 1 ? { status: 429, text: '{"errorCode":"012","errorMessage":"Rate limited"}' } : GOOD; } });
  assert.equal((await desk.question('{}')).length, 1);
  assert.equal(asked, 2);
});
