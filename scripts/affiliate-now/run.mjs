/**
 * Every morning: which commission searches are worth a post TODAY.
 *   node scripts/affiliate-now/run.mjs --out=site/spa/public/data/affiliate-now.json [--open=170] [--per-group=130] [--watch=500]
 * Nothing is published when Naver refuses the pages or too few searches could be proven: yesterday's file stays as it is.
 */
import fs from 'node:fs';
import { arrange, flat, isWorthWriting, judgePage, pickCandidates, pickProduct, pickToCount, pickToOpen, pickToWatch, RISING, WEEK } from './rules.mjs';
import { seasonsNow } from './season.mjs';
import { countPosts, dailyVisitors, openPage, readKeys, relatedSearches, searchTrend, wait } from './sources.mjs';

const option = (name, fallback) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.split('=').slice(1).join('=') ?? fallback;
const say = (line) => process.stdout.write(`${line}\n`);
const REFUSALS = 3;
const ENOUGH = 20;

/** Opens the pages one by one, slowly; three refusals in a row end the round. */
async function openAll(rows, now) {
  const opened = [];
  let refused = 0;
  for (const row of rows) {
    const page = await openPage(row.keyword, now);
    if (!page) {
      refused += 1;
      if (refused >= REFUSALS) break;
      await wait(8000);
      continue;
    }
    refused = 0;
    const blogs = [...new Set(page.posts.filter((post) => post.blog && post.age !== null && post.age <= WEEK).map((post) => post.blog))].slice(0, 8);
    const visitors = new Map(await Promise.all(blogs.map(async (blog) => [blog, await dailyVisitors(blog)])));
    const { count, price, product, sold, category } = pickProduct(page.products, row.keyword);
    opened.push({ ...row, ...judgePage(page, visitors), products: count, price: price ?? 0, product, sold, category });
    await wait(700 + Math.random() * 500);
  }
  return { opened, stopped: refused >= REFUSALS };
}

/** Only what the page needs. No blog address and no title of anyone's post leaves this function. */
function toPublic({ keyword, volume, docs, docsAt, category, season, seat, seats, week, small, price, product, sold, up }) {
  return {
    keyword, volume, docs, ...(docsAt ? { docsAt } : {}), category, season, seat, week, up, price, sold,
    small: small ? { age: small.age, visitors: small.visitors } : null,
    seats: seats.slice(0, 12).map(({ kind, age }) => ({ kind, age })),
    product: product ? { name: product.name, price: product.price, reviews: product.reviews, sold: product.sold, image: product.image, url: product.url } : null,
  };
}

async function main() {
  const now = Date.now();
  const out = option('out', '');
  if (!out) throw new Error('--out is required');
  const keys = readKeys();
  if (!keys.adSecret || !(keys.hubKey || keys.openSecret)) throw new Error('Naver keys are missing');

  const seasons = seasonsNow(now);
  const base = JSON.parse(fs.readFileSync(new URL('./nouns.json', import.meta.url), 'utf8'));
  const groups = { ...Object.fromEntries(seasons.map(({ id, nouns }) => [`제철·${id}`, nouns])), ...base };
  const words = new Map(Object.values(groups).flat().map((word) => [flat(word), word]));

  const related = await relatedSearches(keys, groups);
  const candidates = pickCandidates(related.rows, words, { now });
  const counted = await countPosts(keys, pickToCount(candidates, Number(option('per-group', 130))));
  // Every count of today goes into the ledger of real counts (scripts/doc-ledger.cjs) until NAVER stops at 200.
  if (option('measured', '')) fs.writeFileSync(option('measured', ''), JSON.stringify(Object.fromEntries(counted.map(({ keyword, docs, docsAt }) => [keyword, [docs, docsAt ?? new Date(now).toISOString()]]))));
  say(`searches ${related.rows.length} (calls ${related.calls}, failed ${related.failed}) -> buyable ${candidates.length} -> counted ${counted.length}`);

  const watch = pickToWatch(counted, Number(option('watch', 500)));
  const trend = await searchTrend(keys, watch.map((row) => row.keyword), now);
  const watched = watch.map((row) => ({ ...row, up: trend.get(row.keyword) ?? null }));
  say(`trend asked ${watched.length} -> answered ${watched.filter((row) => row.up !== null).length}, rising ${watched.filter((row) => row.up >= RISING).length}`);

  const { opened, stopped } = await openAll(pickToOpen(watched, Number(option('open', 170))), now);
  // For tuning the rules on a PC without asking Naver again.
  if (option('keep', '')) fs.writeFileSync(option('keep', ''), JSON.stringify(opened));
  const rows = arrange(opened.filter(isWorthWriting)).map(toPublic);
  say(`opened ${opened.length}${stopped ? ' (stopped: refused)' : ''} -> open ${opened.filter((row) => row.seat === 'open').length} / narrow ${opened.filter((row) => row.seat === 'narrow').length} / shut ${opened.filter((row) => row.seat === 'shut').length} -> shown ${rows.length} (rising ${rows.filter((row) => row.up >= RISING).length}, in season ${rows.filter((row) => row.season).length}, purchases shown ${rows.filter((row) => row.sold > 0).length})`);
  if (rows.length < ENOUGH) throw new Error(`only ${rows.length} proven searches: the file is left as it was`);

  const file = { schemaVersion: 1, builtAt: new Date(now).toISOString(), seasons: seasons.map(({ id }) => id), looked: { searches: related.rows.length, counted: counted.length, opened: opened.length }, rows };
  fs.writeFileSync(out, `${JSON.stringify(file)}\n`);
  say(`written ${out}`);
}

main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
