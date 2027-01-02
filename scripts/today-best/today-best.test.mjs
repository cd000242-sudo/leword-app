import test from 'node:test';
import assert from 'node:assert/strict';
import { isMoney, isNever, isPastDate, isSameFamily, thingOf } from './words.mjs';
import { daysLate, koreaDate, readDaily, whyToday } from './trend.mjs';
import { boardWords, grewSince, mergeWords, seasonWords, shortlist } from './pool.mjs';
import { shelfOffers, shelfSeeds } from './shelf.mjs';
import { judgePrompt, readJudgement, TOPICS } from './judge.mjs';
import { dayOf, groupSubjects, MONEY_TOPIC, rememberShown, restsToday, selectBest } from './select.mjs';
import { anchorOf, dailyInterest, hiddenVolumes } from './network.mjs';

const NOW = Date.parse('2027-01-02T03:00:00+09:00');
const DAY = 86_400_000;
const answer = (results) => ({ status: 200, text: JSON.stringify({ results }) });
/** value(days ago) -> points, oldest first */
const series = (value, days = 400) => Array.from({ length: days }, (_, i) => days - i).map((ago) => ({ period: koreaDate(NOW, ago), ratio: value(ago) })).filter(({ ratio }) => ratio > 0);

test('money words go to 비즈니스·경제, job ads and library loans do not', () => {
  for (const word of ['2027 출산지원금', '부가세신고기간', '자동차세 연납', '실업급여 상한액', 'ISA계좌', '소상공인 정책자금']) assert.equal(isMoney(word), true, word);
  for (const word of ['예금보험공사채용', '도서관대출', '떡국떡', '눈썰매장', '연금술사']) assert.equal(isMoney(word), false, word);
});

test('flats, giveaways and share prices are never offered', () => {
  for (const word of ['힐스테이트몬테로이', '반포메이플자이', '퇴직감사패', '안랩주가', '무료티비']) assert.equal(isNever(word), true, word);
  for (const word of ['공공임대주택', '졸업식꽃다발', '부가세신고']) assert.equal(isNever(word), false, word);
});

test('a year that is over and a month that is not near are left out', () => {
  assert.equal(isPastDate('2026 연말정산', NOW), true);
  assert.equal(isPastDate('12월 소상공인 지원금', NOW), true);
  assert.equal(isPastDate('2027 연말정산', NOW), false);
  assert.equal(isPastDate('1월가볼만한곳', NOW), false);
  assert.equal(isPastDate('2월여행지추천', NOW), false);
});

test('spellings and angles of one subject are one family', () => {
  assert.equal(isSameFamily('연금저축추천', '연금저축세액공제'), true);
  assert.equal(isSameFamily('ISA계좌', '중개형ISA계좌'), true);
  assert.equal(isSameFamily('눈썰매장', '떡국떡'), false);
  assert.equal(isSameFamily('2027 청년문화패스', '2027 자동차세 연납'), false);
  assert.equal(isSameFamily('2027년 생계급여 금액', '2027 생계급여'), true);
});

test('trend: a holiday that is over is past although this week was its best', () => {
  const sunrise = series((ago) => (ago <= 7 ? 90 : ago >= 365 && ago <= 371 ? 95 : ago >= 351 && ago <= 364 ? 1 : 5));
  assert.equal(readDaily(sunrise, NOW).verdict, 'past');
});

test('trend: last year says the next two weeks are the season', () => {
  const tax = series((ago) => (ago <= 7 ? 12 : ago >= 351 && ago <= 364 ? 40 : 10));
  const read = readDaily(tax, NOW);
  assert.equal(read.verdict, 'season');
  assert.equal(read.next, 300);
  assert.match(whyToday(read, { change: 59, days: 11 }), /작년에는 이 무렵부터 2주 동안 검색이 4배로 늘었습니다/);
});

test('trend: rising, steady, and a word that appeared this week', () => {
  assert.equal(readDaily(series((ago) => (ago <= 7 ? 20 : 10)), NOW).verdict, 'rising');
  assert.equal(readDaily(series(() => 10), NOW).verdict, 'steady');
  assert.equal(readDaily(series((ago) => (ago <= 6 ? 30 : 0)), NOW).verdict, 'new');
  assert.equal(readDaily(series((ago) => (ago % 9 === 0 ? 30 : 0)), NOW).verdict, 'unknown');
  assert.equal(readDaily([], NOW).verdict, 'unknown');
});

test('trend: yesterday that has not arrived is not a drop', () => {
  const late = series(() => 10).slice(0, -1);
  assert.equal(daysLate([late, late.slice(0, -5)], NOW), 1);
  assert.equal(daysLate([], NOW), 0);
  assert.equal(readDaily(late, NOW - DAY).change, 0);
});

test('pool: growth between two warehouses, estimated numbers left out', () => {
  const before = { builtAt: '2026-12-20T00:00:00Z', seeds: [{ keyword: '부가세신고', searchVolume: 1000 }, { keyword: '그대로', searchVolume: 1000 }] };
  const now = { builtAt: '2026-12-31T00:00:00Z', seeds: [{ keyword: '부가세신고', searchVolume: 1600, source: 'biztp:5' }, { keyword: '그대로', searchVolume: 1010 }, { keyword: '처음', searchVolume: 900 }, { keyword: '추정', searchVolume: 900, svEstimated: true }] };
  const grew = grewSince(now, before);
  assert.equal(grew.days, 11);
  assert.deepEqual(grew.rows.map(({ keyword, change }) => [keyword, change]), [['부가세신고', 60]]);
  assert.deepEqual(grewSince(now, null), { days: null, rows: [] });
});

test('pool: one row a word, measured facts of both lists kept, passed months gone', () => {
  const rows = mergeWords([[{ keyword: '부가세 신고', volume: 1600, change: 60, source: 'biztp:5' }], boardWords({ rows: [{ keyword: '부가세신고', searchVolume: 1500, documentCount: 700 }] }, null), [{ keyword: '12월축제', volume: 900 }]], NOW);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].volume, rows[0].docs, rows[0].change], [1600, 700, 60]);
  assert.equal(shortlist(rows).length, 1);
  assert.equal(seasonWords({ seeds: [{ keyword: '설날선물', searchVolume: 900, source: 'month:2' }, { keyword: '단풍', searchVolume: 900, source: 'month:10' }] }, { topics: [{ month: 1, keyword: '연말정산 환급' }] }, 1).length, 2);
});

test('money shelf: this year first, one spelling, no official site and no other year', () => {
  const plain = { scheme: '연말정산', ask: '연말정산', offers: ['연말정산 기간', '2026 연말정산 기간', '연말정산 홈페이지', '연말정산 모의계산'] };
  const dated = { scheme: '연말정산', ask: '2027 연말정산', offers: ['2027 연말정산 기간', '2027 연말정산 일정'] };
  // The bigger plain spelling stays whichever answer came first.
  for (const answers of [[plain, dated], [dated, plain]]) assert.deepEqual(shelfOffers(answers, NOW).map(({ keyword }) => keyword), ['연말정산', '연말정산 기간', '2027 연말정산 일정']);
  assert.deepEqual(shelfOffers([{ ...plain, offers: null }], NOW), []);
  assert.ok(shelfSeeds(NOW).some(({ ask }) => ask === '2027 기초연금'));
  assert.ok(shelfSeeds(Date.parse('2026-11-10T00:00:00Z')).some(({ ask }) => ask === '2027 기초연금'));
});

test('judge: reads the short form, refuses an invented number and an unknown topic', () => {
  const words = ['부가세신고기간', '꽃집', '2027 최저임금 월급', '눈썰매장'];
  const money = TOPICS.indexOf(MONEY_TOPIC) + 1;
  const read = readJudgement(words, { yes: [[1, money, '25일까지 내야 하나', '부가세'], [3, money, '2027년에는 월급이 얼마나 되나', '최저임금'], [4, 99, '어디가 좋은가', '눈썰매']], no: [2] });
  assert.deepEqual([...read.keys()], ['꽃집', '2027최저임금월급']);
  assert.match(judgePrompt(words, '2027-01-02'), /4\. 눈썰매장/);
});

const row = (keyword, group, extra = {}) => ({ keyword, volume: 1000, source: '', trend: { verdict: 'rising', change: 50, next: null, weeks: [] }, judged: { use: true, topic: '국내여행', want: '어디로 가면 좋을까', group }, ...extra });

test('select: one post a subject, the other angles go with it, money stays in its own topic', () => {
  const subjects = groupSubjects([row('부산눈썰매장', '눈썰매장'), row('대구눈썰매장', '눈썰매장', { volume: 5000 }), row('빙어축제', '빙어축제'), row('2027 출산지원금', '출산지원금', { source: 'box' })]);
  assert.deepEqual(subjects.map(({ main }) => main.keyword).sort(), ['2027 출산지원금', '대구눈썰매장', '빙어축제']);
  assert.deepEqual(subjects.find(({ main }) => main.keyword === '대구눈썰매장').also, ['부산눈썰매장']);
  assert.equal(subjects.find(({ main }) => main.keyword === '2027 출산지원금').topic, MONEY_TOPIC);
});

test('select: a full first page, a passed word and an unjudged word are not offered', () => {
  const { topics } = selectBest([row('가', '가', { seat: 'shut' }), row('나나', '나', { trend: { verdict: 'past', change: 1 } }), row('다다', '다', { judged: undefined }), row('라라', '라', { judged: { use: false } })], { now: NOW });
  assert.deepEqual(topics, []);
});

test('select: a subject leads two days, then waits on the other list until it has rested', () => {
  let shown = {};
  const day = (n) => { const result = selectBest([row('빙어축제', '빙어축제')], { now: NOW + n * DAY, shown }); shown = result.shown; return result.topics[0]; };
  assert.deepEqual([day(0).rows[0].day, day(1).rows[0].day], [1, 2]);
  const third = day(2);
  assert.deepEqual([third.rows.length, third.still.length], [0, 1]);
  assert.equal(restsToday(shown, ['빙어축제'], NOW + 10 * DAY), true);
  assert.equal(restsToday(shown, ['빙어축제'], NOW + 16 * DAY), false);
  assert.deepEqual(rememberShown({ 옛말: [dayOf(NOW) - 20, dayOf(NOW) - 19] }, [], NOW), {});
});

test('select: from the second day on, at least half of a full topic was not there yesterday', () => {
  const many = Array.from({ length: 80 }, (_, i) => { const name = String.fromCharCode(0xac00 + i * 97); return row(`${name}${name}${name}`, `${name}${name}`, { volume: 9000 - i * 100 }); });
  let shown = {}; let before = [];
  for (let day = 0; day < 4; day += 1) {
    const { topics, shown: next } = selectBest(many, { now: NOW + day * DAY, shown }); shown = next;
    const today = topics[0].rows.map(({ keyword }) => keyword);
    assert.equal(today.length, 12);
    if (day) { assert.ok(today.filter((word) => !before.includes(word)).length >= 6, `day ${day + 1}`); assert.equal(topics[0].rows.filter((each) => each.day === 1).length, today.filter((word) => !before.includes(word)).length); }
    before = today;
  }
});

test('select: the same day twice keeps the same list', () => {
  const first = selectBest([row('빙어축제', '빙어축제')], { now: NOW });
  const second = selectBest([row('빙어축제', '빙어축제')], { now: NOW + 9 * 3_600_000, shown: first.shown });
  assert.equal(second.topics[0].rows[0].day, 1);
});

test('network: a word without a record is known, a failed question is not', async () => {
  let asked = 0;
  const askOne = async () => { asked += 1; return asked === 1 ? answer([{ title: '가', data: [{ period: '2027-01-01', ratio: 3 }] }]) : { status: 400, text: '' }; };
  const { found } = await dailyInterest({ openId: 'x', openSecret: 'y' }, ['가', '나', '다', '라', '마', '바'], NOW, { askOne, pause: 0, rest: 0, workers: 1 });
  assert.deepEqual([found.get('가').length, found.get('나'), found.has('바')], [1, [], false]);
});

test('a policy word whose size the ad tool hides is measured next to a word whose size is known', async () => {
  const anchor = anchorOf({ 부모급여: { value: 17_910 }, 청년월세지원: { value: 60_000 }, 자동차세연납: { value: 90_000, about: true }, 날씨: { value: 44_000_000 } });
  assert.deepEqual(anchor, { word: '청년월세지원', volume: 60_000 });
  const asked = [];
  const askOne = async (url, { body }) => {
    const groups = JSON.parse(body).keywordGroups.map(({ groupName }) => groupName); asked.push(groups);
    return answer(groups.filter((title) => title !== '아무도안찾는말').map((title) => ({ title, data: [{ ratio: title === '자동차세연납' ? 30 : 50 }, { ratio: title === '자동차세연납' ? 30 : 50 }] })));
  };
  const found = await hiddenVolumes({ openId: 'a', openSecret: 'b' }, ['자동차세연납', '아무도안찾는말', '셋', '넷', '다섯'], anchor, NOW, { askOne, pause: 0 });
  assert.equal(found.get('자동차세연납'), 36_000);
  assert.equal(found.get('아무도안찾는말'), 0);
  assert.ok(asked.length === 2 && asked.every((group) => group.length <= 5 && group[0] === '청년월세지원'));
});

test('the same thing in many towns takes two rows, the other towns go with the first', () => {
  const trend = { verdict: 'season', next: 200, change: 50, weeks: [1, 2] };
  const row = (keyword, volume) => ({ keyword, volume, trend, judged: { use: true, topic: '국내여행', want: '어디가 좋은가', group: keyword } });
  const words = [['안산눈썰매장', 9000], ['대구눈썰매장', 8000], ['김포눈썰매장', 7000], ['용인 눈썰매장', 6000], ['태백 눈꽃축제', 5000], ['해남가볼만한곳', 4000], ['강진가볼만한곳', 3000], ['국내 온천 숙소', 2000]];
  const { topics } = selectBest(words.map(([keyword, volume]) => row(keyword, volume)), { now: NOW });
  assert.deepEqual(topics[0].rows.map(({ keyword }) => keyword), ['안산눈썰매장', '대구눈썰매장', '태백 눈꽃축제', '해남가볼만한곳', '강진가볼만한곳', '국내 온천 숙소']);
  assert.deepEqual(topics[0].rows[0].also, ['김포눈썰매장', '용인 눈썰매장']);
  assert.deepEqual(['대구탕', '고령', '영주권 신청', '전기차 보조금'].map(thingOf), ['', '', '', '']);
});

test('the page adds the question mark, so the question is handed over without one', () => {
  const trend = { verdict: 'rising', next: null, change: 90, weeks: [1, 2] };
  const { topics } = selectBest([{ keyword: '스노우체인', volume: 41_370, trend, judged: { use: true, topic: '자동차', want: '내 차에 맞는 체인과 장착법은?', group: '스노우체인' } }], { now: NOW });
  assert.equal(topics[0].rows[0].want, '내 차에 맞는 체인과 장착법은');
});

test('no answer leaves the size unknown instead of zero', async () => {
  const found = await hiddenVolumes({ openId: 'a', openSecret: 'b' }, ['자동차세연납'], { word: '청년월세지원', volume: 60_000 }, NOW, { askOne: async () => ({ status: 0, text: '' }), pause: 0, rest: 0 });
  assert.equal(found.size, 0);
});

test('the size found this way is marked, so that the page can say about', () => {
  const trend = { verdict: 'season', next: 300, change: 50, weeks: [1, 2] };
  const { topics } = selectBest([{ keyword: '자동차세 연납 신청', volume: 37_000, about: true, source: 'box', trend, judged: { use: true, topic: '자동차', want: '언제 어떻게 내나', group: '자동차세 연납' } }], { now: NOW });
  assert.equal(topics[0].topic, MONEY_TOPIC);
  assert.equal(topics[0].rows[0].about, true);
});
