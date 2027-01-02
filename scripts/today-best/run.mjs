/**
 * "오늘 쓸 말": a short list for each blog topic that changes every day, each word with the reason it is for today.
 *   node scripts/today-best/run.mjs --now=data/seed-db.json --before=old-seed-db.json --data=site/spa/public/data --memory=.today-best/memory.json --out=today-best.json
 * The recommended board keeps its 100 rows a topic and its own rounds; this reads it and writes its own file.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { readKeys, relatedSearches, wait } from '../affiliate-now/sources.mjs';
import { boardWords, grewSince, mergeWords, moneyWords, seasonWords, shortlist } from './pool.mjs';
import { BATCH, judgePrompt, readJudgement, RULES } from './judge.mjs';
import { shelfOffers, shelfSeeds } from './shelf.mjs';
import { anchorOf, completions, dailyInterest, hiddenVolumes } from './network.mjs';
import { selectBest, worth } from './select.mjs';
import { daysLate, LIVE, readDaily } from './trend.mjs';
import { norm } from './words.mjs';

const HOUR = 3_600_000;
const KEEP = { trend: 72 * HOUR, liveTrend: 20 * HOUR, volume: 7 * 24 * HOUR, judged: 21 * 24 * HOUR };
/** An old number is used until its turn to be asked again comes: the search ad budget of a round is small. */
const VOLUME_LASTS = 45 * 24 * HOUR;
const SMALLEST = 100;
/** First sizes of the shelf words, so that the first rounds do not start from nothing. */
const FIRST_VOLUMES = new URL('./first-volumes.json', import.meta.url);

const option = (name, fallback = '') => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.split('=').slice(1).join('=') ?? fallback;
const say = (line) => process.stdout.write(`${line}\n`);
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const fresh = (entry, now, keep) => Boolean(entry) && now - entry.at < keep;
const alive = (entry) => LIVE.includes(entry?.trend?.verdict);

/** Everything a later round can use again. Old answers leave, so the file does not grow. */
function openMemory(file, now) {
  const saved = readJson(file) ?? {};
  const kept = (part, keep) => Object.fromEntries(Object.entries(saved[part] ?? {}).filter(([, entry]) => fresh(entry, now, keep)));
  return { trend: kept('trend', KEEP.trend), volume: { ...(readJson(FIRST_VOLUMES) ?? {}), ...kept('volume', VOLUME_LASTS) }, judged: saved.rules === RULES ? kept('judged', KEEP.judged) : {} };
}

/** The search box: every scheme with and without this year. */
async function askShelf(now) {
  const seeds = shelfSeeds(now); const answers = new Array(seeds.length); let next = 0;
  await Promise.all([1, 2, 3, 4].map(async () => {
    while (next < seeds.length) { const at = next; next += 1; answers[at] = { ...seeds[at], offers: await completions(seeds[at].ask) }; await wait(60); }
  }));
  const silent = answers.filter(({ offers }) => offers === null).length;
  say(`search box: asked ${seeds.length}, no answer ${silent}`);
  return shelfOffers(answers, now);
}

/** Monthly searches of the words the warehouse does not know: new words first, then the oldest numbers. Unknown stays unknown. */
async function measureVolumes(keys, words, memory, now, { max, until }) {
  const due = [...new Set(words.map(norm))].filter((key) => !fresh(memory[key], now, KEEP.volume))
    .sort((a, b) => (memory[a]?.at ?? 0) - (memory[b]?.at ?? 0)).slice(0, max);
  const volume = { ...memory }; let asked = 0;
  if (!keys.adLicense) { say('volume: no search ad key'); return volume; }
  for (let i = 0; i < due.length && Date.now() < until; i += 5) {
    const hints = due.slice(i, i + 5);
    const { rows, failed } = await relatedSearches(keys, { box: hints }, { pause: 250 });
    if (failed) continue;
    asked += hints.length;
    const found = new Map(rows.map((row) => [norm(row.keyword), row.volume]));
    for (const key of hints) volume[key] = { at: now, value: found.get(key) ?? 0 };
  }
  say(`volume: due ${due.length}, measured ${asked}`);
  return volume;
}

/** A "0" of the search ad tool is not an answer: ask the trend how big the word really is. */
async function uncoverVolumes(keys, words, volume, now, until) {
  const anchor = anchorOf(volume);
  const due = [...new Set(words.map(norm))].filter((key) => volume[key] && !volume[key].value && !volume[key].about);
  if (!anchor || !due.length) return volume;
  const found = await hiddenVolumes(keys, due, anchor, now, { until });
  say(`hidden: due ${due.length}, uncovered ${[...found.values()].filter((value) => value >= SMALLEST).length} of ${found.size}`);
  return { ...volume, ...Object.fromEntries([...found].map(([key, value]) => [key, { at: volume[key].at, value, about: true }])) };
}

async function measureTrends(keys, words, memory, now, { max, until }) {
  const due = words.filter((word) => !fresh(memory[norm(word)], now, alive(memory[norm(word)]) ? KEEP.liveTrend : KEEP.trend)).slice(0, max);
  const { found, calls, refusals } = await dailyInterest(keys, due, now, { until, workers: 4 });
  const late = daysLate([...found.values()], now);
  say(`trend: due ${due.length}, measured ${found.size} in ${calls} calls, newest day is ${late} day(s) late${refusals ? `, refused: ${refusals}` : ''}`);
  return { ...memory, ...Object.fromEntries([...found].map(([word, points]) => [norm(word), { at: now, trend: readDaily(points, now - late * 24 * HOUR) }])) };
}

/** The subscription agents of this repository, one after the other until one answers in the asked form. */
function agentJudge() {
  const require = createRequire(import.meta.url);
  require('ts-node/register/transpile-only');
  const { createDefaultAgentChain } = require('../../src/utils/agent-cli/defaultChain');
  const { runWithAnyAgent } = require('../../src/utils/agent-cli/runAny');
  const { tryExtractJson } = require('../../src/utils/agent-cli/parse');
  const chain = createDefaultAgentChain({ claudeModel: 'sonnet' });
  return async (prompt) => tryExtractJson((await runWithAnyAgent(prompt, chain, { timeoutMs: 180_000 })).reply);
}

async function judgeWords(words, memory, now, { max, until, judge }) {
  const due = words.filter((word) => !memory[norm(word)]).slice(0, max);
  const groups = Array.from({ length: Math.ceil(due.length / BATCH) }, (_, i) => due.slice(i * BATCH, i * BATCH + BATCH));
  const judged = { ...memory }; let read = 0;
  const today = new Date(now + 9 * HOUR).toISOString().slice(0, 10);
  await Promise.all([1, 2, 3].map(async () => {
    while (groups.length && Date.now() < until) {
      const group = groups.shift();
      try {
        for (const [key, answer] of readJudgement(group, await judge(judgePrompt(group, today)))) { judged[key] = { at: now, ...answer }; read += 1; }
      } catch (error) { say(`judge: a group failed: ${String(error?.message ?? error).slice(0, 120)}`); }
    }
  }));
  say(`judge: due ${due.length}, read ${read}`);
  return judged;
}

async function main() {
  const started = Date.now();
  const until = started + Number(option('minutes', '30')) * 60_000;
  const share = (part) => started + (until - started) * part;
  const data = option('data'); const memoryFile = option('memory', '.today-best/memory.json'); const out = option('out', 'today-best.json');
  const nowDb = readJson(option('now')); const beforeDb = readJson(option('before'));
  if (!nowDb?.seeds?.length) throw new Error('--now: the warehouse could not be read');
  const board = (name) => readJson(path.join(data, `${name}.json`));
  const keys = readKeys(); const memory = openMemory(memoryFile, started);
  const month = new Date(started + 9 * HOUR).getUTCMonth() + 1;

  const grew = grewSince(nowDb, beforeDb);
  const offers = await askShelf(started);
  const offered = offers.map(({ keyword }) => keyword);
  const volumes = await uncoverVolumes(keys, offered, await measureVolumes(keys, offered, memory.volume, started, { max: Number(option('volume-max', '150')), until: share(0.25) }), started, share(0.35));
  const box = offers.map((row) => ({ ...row, volume: volumes[norm(row.keyword)]?.value ?? null, about: volumes[norm(row.keyword)]?.about })).filter(({ volume }) => volume >= SMALLEST);
  const wide = shortlist(mergeWords([grew.rows, seasonWords(nowDb, board('seasonal-keywords'), month), moneyWords(nowDb), boardWords(board('preemption-board'), board('today-picks'))], started));
  const pool = mergeWords([box, wide], started);
  say(`pool: grew ${grew.rows.length} in ${grew.days} days, box ${box.length}, asked about ${pool.length}`);

  const trends = await measureTrends(keys, pool.map(({ keyword }) => keyword), memory.trend, started, { max: Number(option('trend-max', '2400')), until: share(0.6) });
  const seats = board('seat-now')?.seats ?? {};
  const living = pool.map((row) => ({ ...row, trend: trends[norm(row.keyword)]?.trend, seat: seats[row.keyword]?.seat })).filter(alive)
    .sort((a, b) => worth(b) - worth(a));
  const judged = option('no-ai') ? memory.judged : await judgeWords(living.map(({ keyword }) => keyword), memory.judged, started, { max: Number(option('judge-max', '1300')), until: share(0.95), judge: agentJudge() });
  fs.mkdirSync(path.dirname(memoryFile), { recursive: true });
  fs.writeFileSync(memoryFile, JSON.stringify({ rules: RULES, trend: trends, volume: volumes, judged }));

  const last = readJson(path.join(data, 'today-best.json'));
  const { topics, shown } = selectBest(living.map((row) => ({ ...row, judged: judged[norm(row.keyword)] })), { now: started, shown: last?.shown ?? {}, monthlyDays: grew.days });
  const rows = topics.reduce((sum, topic) => sum + topic.rows.length, 0);
  say(`living ${living.length} -> topics ${topics.length}, words for today ${rows}`);
  if (rows < 20) throw new Error('too few words: the published file is left as it was');
  fs.writeFileSync(out, `${JSON.stringify({ schemaVersion: 1, builtAt: new Date(started).toISOString(), monthlyDays: grew.days, topics, shown })}\n`);
}

main().then(() => process.exit(0)).catch((error) => { process.stderr.write(`${error.message}\n`); process.exit(1); });
