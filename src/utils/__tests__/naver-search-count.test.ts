import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEARCH_DAY_STOP, searchDay, searchesToday, takeSearch } from '../naver-search-count';
import { naverApiFetch, resetApiHubSessionState, transformNaverRequest } from '../naver-api-hub';

// The keys saved on this computer must never reach a test, nor its output.
vi.mock('../environment-manager', () => ({ EnvironmentManager: { getInstance: () => ({ getConfig: () => ({}) }) } }));

const plain = require('../../../scripts/lib/naver-search-count.cjs');
const day = require('../../../scripts/lib/naver-search-day.cjs');

const BEFORE = Date.parse('2026-12-30T10:00:00+09:00');
const AFTER = Date.parse('2027-01-26T10:00:00+09:00');
const BLOG = 'https://openapi.naver.com/v1/search/blog.json?query=a';
let folder = '';

beforeEach(() => { for (const name of ['NAVER_APIHUB_KEY_ID', 'NAVER_APIHUB_KEY', 'NAVER_APIHUB_KEY_POOL']) vi.stubEnv(name, ''); folder = fs.mkdtempSync(path.join(os.tmpdir(), 'naver-count-')); vi.stubEnv('LEWORD_SEARCH_COUNT_DIR', folder); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); resetApiHubSessionState(); fs.rmSync(folder, { recursive: true, force: true }); });
const fill = (key: string, now: number, size: number) => { takeSearch(BLOG, key, now); const [file] = fs.readdirSync(folder); fs.writeFileSync(path.join(folder, file), '.'.repeat(size)); };

describe('searches of one key, one day', () => {
  it('counts only searches, each key by itself, and never writes the key down', () => {
    takeSearch(BLOG, 'key-a', AFTER); takeSearch(BLOG, 'key-a', AFTER); takeSearch(BLOG, 'key-b', AFTER);
    takeSearch('https://openapi.naver.com/v1/datalab/search', 'key-a', AFTER);
    expect([searchesToday('key-a', AFTER), searchesToday('key-b', AFTER)]).toEqual([2, 1]);
    expect(fs.readdirSync(folder).join()).not.toMatch(/key-/);
  });

  it('stops at 4,800 from 2027-01-25, starts again the next day, and never stops before that date', () => {
    fill('key-a', AFTER, SEARCH_DAY_STOP - 1);
    expect([takeSearch(BLOG, 'key-a', AFTER), takeSearch(BLOG, 'key-a', AFTER)]).toEqual([true, false]);
    expect(takeSearch(BLOG, 'key-a', AFTER + 86_400_000)).toBe(true);
    fs.writeFileSync(path.join(folder, fs.readdirSync(folder)[0].replace(/^\d{8}/, searchDay(BEFORE))), '.'.repeat(9_000));
    expect(takeSearch(BLOG, 'key-a', BEFORE)).toBe(true);
  });

  it('a folder that cannot be made does not stop a search', () => {
    fs.writeFileSync(path.join(folder, 'taken'), 'x');
    vi.stubEnv('LEWORD_SEARCH_COUNT_DIR', path.join(folder, 'taken', 'inside'));
    expect(takeSearch(BLOG, 'key-a', AFTER)).toBe(true);
  });

  it('both roads to NAVER count, and past the stop nothing leaves the computer', async () => {
    vi.useFakeTimers({ now: AFTER, toFake: ['Date'] });
    const sent = vi.fn(async () => new Response('{"items":[]}', { status: 200 }));
    vi.stubGlobal('fetch', sent);
    const headers = { 'X-Naver-Client-Id': 'key-a', 'X-Naver-Client-Secret': 's' };
    fill('key-a', AFTER, SEARCH_DAY_STOP - 2);
    expect((await naverApiFetch(BLOG, { headers })).status).toBe(200);
    expect(transformNaverRequest(BLOG, headers).url).toContain('openapi.naver.com');
    expect((await naverApiFetch(BLOG, { headers })).status).toBe(429);
    expect(() => transformNaverRequest(BLOG, headers)).toThrow();
    expect(sent).toHaveBeenCalledTimes(1);
  });
});

describe('the scheduled jobs together', () => {
  it('counts what finished jobs used and what running jobs may still use', () => {
    const artifacts = [{ name: 'naver-search-20270126-300-1-1-picks-0' }, { name: 'naver-search-20270126-50-2-1-a-0' }, { name: 'naver-search-20270125-999-3-1-a-0' }, { name: 'board' }];
    const running = [{ id: 7, path: '.github/workflows/topic-briefs.yml' }, { id: 8, path: '.github/workflows/topic-briefs.yml' }, { id: 9, path: '.github/workflows/other.yml' }];
    expect(day.leftToday({ artifacts, running, shares: { 'topic-briefs.yml': 130 }, runId: 7, now: AFTER })).toEqual({ used: 350, reserved: 130, left: day.JOBS_DAY_STOP - 480 });
    expect(day.leftToday({ artifacts: [{ name: 'naver-search-20270126-9000-1-1-a-0' }], running: [], shares: {}, runId: 1, now: AFTER }).left).toBe(0);
  });

  it('start tells the job where to count and what is left; end leaves the number in a name', async () => {
    const env = { RUNNER_TEMP: folder, GITHUB_ENV: path.join(folder, 'env'), GITHUB_OUTPUT: path.join(folder, 'out'), GITHUB_API_URL: 'https://api', GITHUB_REPOSITORY: 'a/b', GITHUB_RUN_ID: '5', GITHUB_RUN_ATTEMPT: '1', GITHUB_JOB: 'picks', GH_TOKEN: 't' } as Record<string, string>;
    const answer = async (url: string) => new Response(JSON.stringify(url.includes('artifacts') ? { artifacts: [{ name: 'naver-search-20270126-100-1-1-a-0', created_at: '2027-01-26T00:00:00Z' }] } : { workflow_runs: [] }));
    await day.start(env, BEFORE, answer);
    expect(fs.readFileSync(env.GITHUB_ENV, 'utf8')).not.toContain('DAY_LEFT');
    await day.start(env, AFTER, answer);
    expect(fs.readFileSync(env.GITHUB_ENV, 'utf8')).toContain(`LEWORD_SEARCH_DAY_LEFT=${day.JOBS_DAY_STOP - 100}\n`);
    const job = { LEWORD_SEARCH_COUNT_FILE: path.join(folder, 'naver-search-calls'), LEWORD_SEARCH_DAY_LEFT: '2' };
    vi.stubEnv('LEWORD_SEARCH_COUNT_FILE', job.LEWORD_SEARCH_COUNT_FILE); vi.stubEnv('LEWORD_SEARCH_DAY_LEFT', '2');
    expect([plain.takeSearch(AFTER, job), takeSearch(BLOG, 'any', AFTER), plain.takeSearch(AFTER, job), takeSearch(BLOG, 'any', AFTER)]).toEqual([true, true, false, false]);
    day.end({ ...env, ...job }, AFTER);
    expect(fs.readFileSync(env.GITHUB_OUTPUT, 'utf8')).toContain('name=naver-search-20270126-2-5-1-picks-0');
  });
});
