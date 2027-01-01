import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

/**
 * From 2027-01-25 one key answers 5,000 searches a day, and all scheduled jobs of this repository and of the website share it
 * (they spent about 40,000 a day in December 2026). Every step that receives the key states its share, and the worst day fits.
 */
const ROOT = path.join(__dirname, '..', '..', '..');
const WORKFLOWS = path.join(ROOT, '.github', 'workflows');
const read = (name: string) => fs.readFileSync(path.join(WORKFLOWS, name), 'utf8').replace(/\r\n/g, '\n');
const script = (name: string) => fs.readFileSync(path.join(ROOT, 'scripts', name), 'utf8');

const DAILY_LIMIT = 5_000;
/** The website's own jobs (naver repository: golden briefing, topics now, YouTube gap, debate news). */
const SITE_SHARE = 700;

/** Working rounds on the worst day (a Monday or Friday with the full golden round); spare schedule ticks end at once. */
const ROUNDS: Record<string, number> = {
  'today-picks.yml': 3, 'adsense-benchmarks.yml': 16, 'affiliate-golden-keywords.yml': 1, 'issue-niche-board.yml': 3,
  'preemption-board.yml': 1, 'preemption-daily.yml': 1, 'topic-briefs.yml': 3, 'upcoming-topics.yml': 2,
  'homefeed-speed.yml': 6, // publish-homefeed-speed.ts rests four hours between rounds from that day on
  'homefeed-guides.yml': 24, // follows the hourly benchmark round; one news search per card, 26 cards
  'keyword-enrich.yml': 18, 'agent-worker.yml': 1,
  'today-best.yml': 2, // trend only, no search
};
/** build-seed-db.js --maxAgeDays=1: the first step of today-picks really searches in one round of the three. */
const ONCE_A_DAY = 'today-picks.yml';
/** What stays free for the owner's own programs, which use the same key. */
const OWNER_SHARE = 200;
/** These two talk to NAVER without the app's shared door and keep their own count. */
const OWN_COUNT: Record<string, { rounds: number; calls: () => number }> = {
  'affiliate-now.yml': { rounds: 1, calls: () => Number(/CALLS_AFTER_LIMITS = (\d+)/.exec(script('affiliate-now/sources.mjs'))![1]) },
  'seat-now.yml': { rounds: 12, calls: () => Number(/CALLS_AFTER_LIMITS = (\d+)/.exec(script('seat-now/run.mjs'))![1]) },
};
/** The four discovery shards of the golden board run the same step side by side. */
const SHARDS = 4;

const withKey = fs.readdirSync(WORKFLOWS).filter((name) => /^\s*NAVER_APIHUB_KEY: /m.test(read(name)));
const shares = (name: string) => [...read(name).matchAll(/^\s*NAVER_APIHUB_KEY: .*\n\s*LEWORD_SEARCH_CALL_CEILING: '(\d+)'/gm)].map((hit) => Number(hit[1]));

describe('5,000 searches a day, shared', () => {
  it.each(withKey)('%s states its share or keeps its own count', (name) => {
    if (OWN_COUNT[name]) return expect(OWN_COUNT[name].calls()).toBeGreaterThan(0);
    expect(ROUNDS[name], 'add it to ROUNDS').toBeGreaterThan(0);
    expect(shares(name)).toHaveLength((read(name).match(/^\s*NAVER_APIHUB_KEY: /gm) || []).length);
    return undefined;
  });

  it('the worst day fits next to the website', () => {
    const steps = Object.entries(ROUNDS).map(([name, rounds]) => {
      const calls = shares(name);
      const extra = name === 'preemption-board.yml' ? calls[1] * (SHARDS - 1) : 0;
      const once = name === ONCE_A_DAY ? calls[0] * (rounds - 1) : 0;
      return (calls.reduce((sum, value) => sum + value, 0) + extra) * rounds - once;
    });
    const own = Object.values(OWN_COUNT).map(({ rounds, calls }) => rounds * calls());
    const total = [...steps, ...own].reduce((sum, value) => sum + value, 0);
    expect(total).toBeGreaterThan(2_000);
    expect(total).toBeLessThanOrEqual(DAILY_LIMIT - SITE_SHARE - OWNER_SHARE);
  });

  it('every job that holds the key reads the day before its first search and leaves its count after the last', () => {
    for (const name of withKey) {
      const jobs = read(name).split('\njobs:\n')[1].split(/^(?= {2}[\w-]+:\n)/m).filter((job) => job.includes('NAVER_APIHUB_KEY: '));
      for (const job of jobs) {
        const at = (mode: string) => job.search(new RegExp(`uses: \\./\\.github/actions/naver-search-day\\n\\s+with:\\n\\s+mode: ${mode}\\n`));
        expect(at('start'), name).toBeGreaterThan(0);
        expect(at('start'), name).toBeLessThan(job.indexOf('NAVER_APIHUB_KEY: '));
        expect(at('end'), name).toBeGreaterThan(job.lastIndexOf('NAVER_APIHUB_KEY: '));
      }
    }
    for (const name of ['affiliate-now.yml', 'seat-now.yml']) expect(read(name), name).toMatch(/sparse-checkout: \|\n +\.github\n/);
  });

  it('today-picks stops asking before its own ceiling cuts it off', () => {
    const live = Number(/LIVE_CALLS_AFTER_LIMITS = (\d+)/.exec(script('today-picks-measure.js'))![1]);
    expect(live).toBeLessThan(shares('today-picks.yml')[1]);
  });

  it('jobs that check out only a part of the repository get the shared rules too', () => {
    for (const name of ['affiliate-now.yml', 'seat-now.yml']) expect(read(name), name).toMatch(/sparse-checkout: \|\n(?: +[\w./-]+\n)*? +scripts\/lib\n/);
    expect(read('affiliate-now.yml')).toMatch(/scripts\/lib\n\s+data\n/);
  });
});

describe('the ledger reaches everyone who counts documents', () => {
  it('is packed into the app and into the API server', () => {
    const files = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).build.files as string[];
    for (const file of ['data/doc-ledger.json', 'scripts/lib/doc-ledger.cjs', 'scripts/lib/naver-search-limits.cjs']) expect(files).toContain(file);
    expect(fs.readFileSync(path.join(ROOT, 'apps', 'api', 'Dockerfile'), 'utf8')).toContain('COPY data/doc-ledger.json ./data/doc-ledger.json');
  });

  it('is filled every day from the sweep, which now covers every seed the boards can use', () => {
    expect(read('today-picks.yml')).toMatch(/today-picks-sweep\.js .*--calls=2500 --minVolume=500/);
    expect(read('doc-ledger.yml')).toMatch(/restore-keys: today-picks-inventory-/);
  });
});
