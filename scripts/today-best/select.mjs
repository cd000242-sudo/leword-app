/** Which words a member sees today. A topic shows what it has: nothing is added to reach a round number. */
import { isMoney, isSameFamily, norm, thingOf } from './words.mjs';
import { LIVE, whyToday } from './trend.mjs';

const DAY = 86_400_000;
export const MONEY_TOPIC = '비즈니스·경제';
export const PER_TOPIC = 12;
/** Members ask for benefits and taxes most, and the shelf is the widest. */
export const PER_MONEY = 24;
/** A subject leads for this many days; after that it is only on the "still rising" list until it has rested. */
export const SHOW_DAYS = 2;
export const REST_DAYS = 10;
/** Yesterday's subjects fill at most this part of a topic, so that a member who comes every day finds new ones every day. */
const AGAIN = 0.5;
const WITH = 5;
/** The same thing in town after town (seven 눈썰매장 on 2027-01-02) reads as a repetition: this many lead, the other towns go with the first. */
const TOWNS = 2;
/** A word only an owner or a visitor can write about still helps some members, but it does not lead. */
const OWN = 1.5;
/** Ten times the searches weigh as much as growing twice as fast. */
const SIZE = 1.6;
const SEAT_WORTH = { open: 1.2, narrow: 0.6, quiet: 0.3 };

export const dayOf = (now) => Math.floor((now + 9 * 3_600_000) / DAY);
const live = (row) => row.judged?.use && LIVE.includes(row.trend?.verdict);
const topicOf = (row) => (row.source === 'box' || isMoney(row.keyword) ? MONEY_TOPIC : row.judged.topic);
const namesOf = ({ topic, main }) => [norm(main.keyword), `${topic}/${norm(main.judged.group)}`];

/** shown: { name: [first day, last day] }. Led long enough and has not rested since. */
export function restsToday(shown, names, now) {
  const today = dayOf(now);
  return names.some((name) => { const days = shown?.[name]; return Boolean(days) && today - days[0] >= SHOW_DAYS && today - days[1] < REST_DAYS; });
}

export function rememberShown(shown, names, now) {
  const today = dayOf(now);
  const next = Object.fromEntries(Object.entries(shown ?? {}).filter(([, [, last]]) => today - last < REST_DAYS));
  for (const name of names) next[name] = next[name] && today - next[name][0] < SHOW_DAYS ? [next[name][0], today] : next[name] ?? [today, today];
  return next;
}

/** Growth and size together: a word of a few hundred searches must not lead over one that thousands look up. */
export function worth(row) {
  const growth = Math.min(200, Math.max(row.trend.verdict === 'season' ? row.trend.next : 0, row.trend.change ?? 0, row.change ?? 0));
  const size = Math.log10(Math.max(100, row.volume ?? 100));
  return growth / 60 + SIZE * Math.min(5, size) + (row.trend.verdict === 'rising' ? 0 : 0.6) + (SEAT_WORTH[row.seat] ?? 0) - (row.judged?.own ? OWN : 0);
}

const inOtherTowns = (subjects, { topic, keyword }) => {
  const thing = thingOf(keyword);
  const towns = thing ? subjects.filter((subject) => subject.topic === topic && thingOf(subject.main.keyword) === thing) : [];
  return towns.length >= TOWNS ? towns[0] : undefined;
};

/** One post a subject: the other spellings and angles of it go into `also`, which is what the post should cover too. */
export function groupSubjects(rows) {
  const subjects = [];
  for (const row of rows.filter(live).map((each) => ({ ...each, topic: topicOf(each), worth: worth(each) })).sort((a, b) => b.worth - a.worth)) {
    const same = subjects.find(({ topic, main }) => topic === row.topic && (main.judged.group === row.judged.group || isSameFamily(main.keyword, row.keyword))) ?? inOtherTowns(subjects, row);
    if (!same) { subjects.push({ topic: row.topic, main: row, also: [] }); continue; }
    if (same.also.length < WITH && ![same.main.keyword, ...same.also].some((word) => norm(word) === norm(row.keyword))) same.also.push(row.keyword);
  }
  return subjects;
}

const toRow = ({ main, also }, shown, now, monthlyDays) => ({
  keyword: main.keyword, want: main.judged.want.replace(/[\s?.!]+$/, ''), kind: main.trend.verdict,
  why: whyToday(main.trend, { change: main.change, days: monthlyDays }),
  volume: main.volume ?? null, ...(main.about ? { about: true } : {}), docs: main.docs ?? null, weeks: main.trend.weeks, also, ...(main.judged.own ? { own: true } : {}),
  day: dayOf(now) - (shown[norm(main.keyword)]?.[0] ?? dayOf(now)) + 1,
});

const ledBefore = (shown, names, now) => names.some((name) => shown?.[name] && shown[name][0] < dayOf(now));

/** Today's subjects of one topic, and the ones that had their days or found no seat. */
function seatTopic(subjects, shown, now, limit) {
  const groups = { fresh: [], again: [], rest: [] };
  for (const subject of subjects) { const names = namesOf(subject); groups[restsToday(shown, names, now) ? 'rest' : ledBefore(shown, names, now) ? 'again' : 'fresh'].push(subject); }
  const kept = Math.max(Math.floor(limit * AGAIN), limit - groups.fresh.length);
  const again = groups.again.slice(0, kept);
  const chosen = [...again, ...groups.fresh.slice(0, limit - again.length)].sort((a, b) => b.main.worth - a.main.worth);
  return { chosen, left: [...groups.again.slice(kept), ...groups.rest].sort((a, b) => b.main.worth - a.main.worth).slice(0, limit) };
}

/**
 * rows: { keyword, volume, change, docs, source, seat, trend, judged } -> { topics: [{ topic, rows, still }], shown }.
 * A first page that is measured as shut is not offered at all.
 */
export function selectBest(rows, { now, shown = {}, monthlyDays = null } = {}) {
  const byTopic = new Map();
  for (const subject of groupSubjects(rows.filter(({ seat }) => seat !== 'shut'))) byTopic.set(subject.topic, [...(byTopic.get(subject.topic) ?? []), subject]);
  const led = [];
  const topics = [...byTopic].map(([topic, subjects]) => {
    const { chosen, left } = seatTopic(subjects, shown, now, topic === MONEY_TOPIC ? PER_MONEY : PER_TOPIC);
    led.push(...chosen.flatMap(namesOf));
    const toRows = (list) => list.map((subject) => toRow(subject, shown, now, monthlyDays));
    return { topic, rows: toRows(chosen), still: toRows(left) };
  }).filter((topic) => topic.rows.length || topic.still.length)
    .sort((a, b) => Number(b.topic === MONEY_TOPIC) - Number(a.topic === MONEY_TOPIC) || b.rows.length - a.rows.length);
  return { topics, shown: rememberShown(shown, led, now) };
}
