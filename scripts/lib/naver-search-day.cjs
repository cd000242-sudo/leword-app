/**
 * One count for all scheduled jobs that share the NAVER key. Every step has its own share (LEWORD_SEARCH_CALL_CEILING), but extra
 * rounds (a late schedule, a run started by hand) could still add up past the 5,000 a day that a key answers from 2027-01-25.
 *   node scripts/lib/naver-search-day.cjs start   before the first search of a job: reads what the day has used, writes what is left
 *   node scripts/lib/naver-search-day.cjs end     after the last one: names the artifact that tells the next jobs
 * Runners share no disk, so the count travels in the NAME of a one-day artifact; one listing then answers for the whole day.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { searchLimitsApply } = require('./naver-search-limits.cjs');

/** 5,000 less a margin, less what the website's own jobs (700) and the owner's programs (200) may use with the same key. */
const JOBS_DAY_STOP = 4_800 - 700 - 200;
const NAME = /^naver-search-(\d{8})-(\d+)-/;

const kstDay = (now) => new Date(now + 9 * 3_600_000).toISOString().slice(0, 10).replace(/-/g, '');

/** What one round of a workflow may use: the shares it states next to the key. */
const roundShare = (yaml) => [...yaml.replace(/\r\n/g, '\n').matchAll(/^\s*LEWORD_SEARCH_CALL_CEILING: '(\d+)'/gm)].reduce((sum, hit) => sum + Number(hit[1]), 0);

/** Finished jobs count what they really used, running ones count with their full share. */
function leftToday({ artifacts, running, shares, runId, now }) {
  const today = kstDay(now);
  const used = artifacts.reduce((sum, { name }) => { const hit = NAME.exec(name); return hit && hit[1] === today ? sum + Number(hit[2]) : sum; }, 0);
  const reserved = running.reduce((sum, run) => (String(run.id) === String(runId) ? sum : sum + (shares[path.basename(run.path || '')] || 0)), 0);
  return { used, reserved, left: Math.max(0, JOBS_DAY_STOP - used - reserved) };
}

async function listDay(ask, now) {
  const found = [];
  for (let page = 1; page <= 5; page += 1) {
    const { artifacts = [] } = await ask(`/actions/artifacts?per_page=100&page=${page}`);
    found.push(...artifacts);
    const oldest = artifacts[artifacts.length - 1];
    if (artifacts.length < 100 || Date.parse(oldest.created_at) < now - 26 * 3_600_000) break;
  }
  return found;
}

async function start(env, now = Date.now(), fetchImpl = fetch) {
  const file = path.join(env.RUNNER_TEMP, 'naver-search-calls');
  fs.appendFileSync(env.GITHUB_ENV, `LEWORD_SEARCH_COUNT_FILE=${file}\n`);
  const ask = async (address) => {
    const answer = await fetchImpl(`${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}${address}`, { headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20_000) });
    if (!answer.ok) throw new Error(`GitHub ${answer.status}`);
    return answer.json();
  };
  const folder = path.join(__dirname, '..', '..', '.github', 'workflows');
  const shares = Object.fromEntries(fs.readdirSync(folder).map((name) => [name, roundShare(fs.readFileSync(path.join(folder, name), 'utf8'))]));
  const [artifacts, runs] = await Promise.all([listDay(ask, now), ask('/actions/runs?status=in_progress&per_page=100')]);
  const day = leftToday({ artifacts, running: runs.workflow_runs || [], shares, runId: env.GITHUB_RUN_ID, now });
  console.log(`오늘 자동 작업이 네이버 검색을 ${day.used}번 썼고, 지금 도는 작업 몫이 ${day.reserved}번입니다. 남은 몫 ${day.left}번(2027-01-25 부터 지킴).`);
  if (searchLimitsApply(now)) fs.appendFileSync(env.GITHUB_ENV, `LEWORD_SEARCH_DAY_LEFT=${day.left}\n`);
}

function end(env, now = Date.now()) {
  let made = 0;
  try { made = fs.statSync(env.LEWORD_SEARCH_COUNT_FILE || '').size; } catch { /* this round searched nothing */ }
  console.log(`이번 작업이 부른 네이버 검색: ${made}번`);
  const name = `naver-search-${kstDay(now)}-${made}-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}-${env.GITHUB_JOB}-${env.JOB_INDEX || 0}`;
  fs.appendFileSync(env.GITHUB_OUTPUT, `made=${made}\nname=${name}\nfile=${env.LEWORD_SEARCH_COUNT_FILE || ''}\n`);
}

module.exports = { JOBS_DAY_STOP, roundShare, leftToday, start, end };
if (require.main === module) {
  const mode = process.argv[2];
  Promise.resolve().then(() => (mode === 'end' ? end(process.env) : start(process.env)))
    // The step's own share still holds, so a round is not lost because the listing failed.
    .catch((error) => console.log(`::warning::네이버 검색 하루 합계를 읽지 못했습니다(${error.message}). 단계마다 정한 몫만 지킵니다.`));
}
