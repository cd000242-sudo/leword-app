/**
 * When were the posts that the AI briefing quotes written, and by how big a blog?
 *   node scripts/seat-now/cited.mjs --data=site/spa/public/data [--open=1500] [--minutes=8]
 * A post keeps its date, so each post is opened once. Only the post number, its day and "small blog or not" are written:
 * no visitor figure is attached to a post that the page links to by name.
 */
import fs from 'node:fs';
import path from 'node:path';
import { daysAgo } from '../affiliate-now/page.mjs';
import { SMALL_BLOG } from '../affiliate-now/rules.mjs';
import { ask, dailyVisitors, wait } from '../affiliate-now/sources.mjs';
import { citedPosts, dayOf, pickUnread } from './cited-rules.mjs';

const option = (name, fallback) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.split('=').slice(1).join('=') ?? fallback;
const say = (line) => process.stdout.write(`${line}\n`);
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const DESK = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function readPost({ blog, no }) {
  const now = Date.now();
  const html = await ask(`https://blog.naver.com/PostView.naver?blogId=${encodeURIComponent(blog)}&logNo=${no}`, { headers: { 'User-Agent': DESK } }, 12_000, 'text');
  if (!html) return null;
  const visitors = await dailyVisitors(blog);
  return { day: dayOf(html, now, daysAgo), small: visitors > 0 ? visitors <= SMALL_BLOG : null, at: new Date(now).toISOString() };
}

async function main() {
  const data = option('data', '');
  if (!data) throw new Error('--data is required');
  const until = Date.now() + Number(option('minutes', 8)) * 60_000;
  const posts = citedPosts(readJson(path.join(data, 'ai-briefing.json')));
  if (!posts.length) throw new Error('the AI briefing file has no blog posts');
  const out = path.join(data, 'cited-now.json');
  const before = readJson(out)?.posts ?? {};
  const unread = pickUnread(posts, before, Date.now(), Number(option('open', 1500)));
  if (!unread.length) { say('every quoted post is known'); return; }

  const read = {};
  let failed = 0;
  for (let i = 0; i < unread.length && Date.now() < until; i += 4) {
    const part = unread.slice(i, i + 4);
    const answers = await Promise.all(part.map(readPost));
    failed = answers.some(Boolean) ? 0 : failed + 1;
    if (failed >= 3) break;
    answers.forEach((answer, n) => { if (answer) read[part[n].no] = answer; });
    await wait(500);
  }
  const values = Object.values(read);
  say(`quoted posts ${posts.length}, unread ${unread.length} -> read ${values.length}${failed >= 3 ? ' (stopped: refused)' : ''}, dated ${values.filter(({ day }) => day).length}, small blog ${values.filter(({ small }) => small).length}`);
  if (!values.length) throw new Error('no post could be read: the file is left as it was');
  const known = { ...before, ...read };
  fs.writeFileSync(out, `${JSON.stringify({ schemaVersion: 1, builtAt: new Date().toISOString(), posts: Object.fromEntries(posts.filter(({ no }) => known[no]).map(({ no }) => [no, known[no]])) })}\n`);
}

main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
