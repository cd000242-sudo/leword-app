#!/usr/bin/env node
/**
 * 홈판 벤치마크 "각도 틀기" 창고 — 카드 1장마다 이미 다 나온 이야기, 제목에 박을 말, 아직 덜 나온 각도 셋과 그 제목을 구독 AI 로 짓는다.
 *
 * 2026-12-25 사장님 "벤치마킹할 글을 보는 건 좋은데 어떻게 쓰는지 모르겠다 — 이미 사람들이 안 궁금해하는 소재가 됐으니 각도를 틀거나,
 * 제목에 후킹으로 쓸 말과 중요한 내용을 알려 주고, 그걸로 만든 제목을 보여 달라". 전에는 카드 제목과 요약만 보고 제목 20개를 지었다.
 *
 * ## 재료부터 모은다
 *
 * 원문 본문(3편까지) · 관련 기사(네이버 뉴스 검색) · 실제 검색어(자동완성)를 여기서 모아 넘긴다(benchmark-material.cjs).
 * AI 는 도구를 쓰지 않고, 모든 사실은 어느 자료에서 왔는지 표시한다. 자료에 없는 숫자 · 따옴표 · 사실은 거르개(angle-pack-check.ts)가 버린다.
 *
 * ## 한도와 순서
 *
 * 안내 작업과 같은 Claude 구독 주간 한도를 쓴다. 한 장에 드는 양이 옛 제목(2장 묶음)의 약 1.5배라 회차 상한을 그만큼 낮췄다(homefeed-guides.yml).
 * 상위 창(--top) 안에서 분야를 번갈아 고른다 — 한 분야가 상한을 다 쓰면 다른 분야 화면에는 각도가 하나도 안 붙는다.
 * 한도에 닿으면 멈춘다. 다른 엔진으로 넘어가지 않는다(자동 폴백 금지).
 *
 * ## 쓰는 파일
 *
 * - homefeed-benchmark-angles.json: 화면이 카드에 합친다(카드 id → 없으면 원문 주소).
 * - homefeed-benchmark-titles.json: 같은 제목을 넣는다. 판 수집이 다음 회차에 homeTitles 로 붙이고, 앱 AI 비서와 오늘의 추천이 읽는다.
 *
 * 사용:
 *   node scripts/enrich-benchmark-angles.js --board=<board.json> --guides=<guides.json> --store=<angles.json> --titles=<titles.json>
 *     [--max=26] [--top=300] [--concurrency=4] [--budget-min=40] [--summary=<run.json>]
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { serialize } = require('./homefeed-benchmarks-core.cjs');
const { urlOwners, spansCards } = require('./homefeed-benchmarks-story.cjs');
const { cardsForGuides } = require('./enrich-benchmark-guides.js');
const { rankTop, freshEntries, pruneEntries, dropMisfitEntries } = require('./enrich-benchmark-titles.js');
const { isRateLimitError, guideRunSummary } = require('./benchmark-run-summary.cjs');
const { materialFor } = require('./benchmark-material.cjs');

const GRACE_MS = 24 * 60 * 60 * 1000;
const MISS_RETRY_MS = 12 * 60 * 60 * 1000;
const NEWS_URL = 'https://openapi.naver.com/v1/search/news.json';

const arg = (name, fallback = '') => { const hit = process.argv.find((a) => a.startsWith(`--${name}=`)); return hit ? hit.slice(name.length + 3) : fallback; };
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const iso = (ms) => new Date(ms).toISOString();
const timeOf = (v) => { const t = Date.parse(String(v || '')); return Number.isFinite(t) ? t : 0; };
function atomicWrite(file, value) {
  const resolved = path.resolve(file); fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const temp = `${resolved}.${process.pid}.tmp`;
  try { fs.writeFileSync(temp, serialize(value) + '\n', 'utf8'); fs.renameSync(temp, resolved); }
  finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
}

const validPack = (row) => Boolean(row && typeof row.id === 'string' && row.pack && Array.isArray(row.pack.angles) && row.pack.angles.length && timeOf(row.at));

/** 지금 판 카드와 맞거나(id · 원문 주소) 24시간 안에 지은 묶음만 남긴다. 원문이 카드 둘 이상으로 갈라진 묶음은 버린다. */
function prunePacks(store, board, nowMs) {
  const candidates = board && Array.isArray(board.candidates) ? board.candidates : [];
  const ids = new Set(candidates.map((c) => c && c.id).filter(Boolean));
  const urls = new Set(candidates.flatMap((c) => (Array.isArray(c && c.sources) ? c.sources : []).map((s) => s && s.url).filter(Boolean)));
  const owners = urlOwners(candidates);
  const packs = (Array.isArray(store && store.packs) ? store.packs : []).filter(validPack).filter((p) => !spansCards(p.urls, owners))
    .filter((p) => ids.has(p.id) || (Array.isArray(p.urls) && p.urls.some((u) => urls.has(u))) || timeOf(p.at) > nowMs - GRACE_MS);
  const misses = (Array.isArray(store && store.misses) ? store.misses : []).filter((m) => m && typeof m.id === 'string' && timeOf(m.at) > nowMs - MISS_RETRY_MS);
  return { packs, misses };
}

/** 순위를 지키면서 분야를 번갈아 줄 세운다 — 1등끼리 한 바퀴, 2등끼리 한 바퀴. */
function byTurns(cards) {
  const lanes = new Map();
  for (const card of cards) lanes.set(card.category, [...(lanes.get(card.category) || []), card]);
  const out = [];
  for (let i = 0; out.length < cards.length; i++) for (const lane of lanes.values()) if (lane[i]) out.push(lane[i]);
  return out;
}

/** 이번 회차에 지을 카드 — 상위 창 안에서 묶음이 없는 카드 먼저, 옛 규칙으로 지은 카드는 그다음. 최대 max. */
function pickPackTargets(cards, store, rules, { top = 300, max = 26 } = {}) {
  const coveredBy = (list) => {
    const ids = new Set(list.map((p) => p.id)); const urls = new Set(list.flatMap((p) => (Array.isArray(p.urls) ? p.urls : [])));
    return (c) => ids.has(c.id) || c.urls.some((u) => urls.has(u));
  };
  const isCurrent = coveredBy(store.packs.filter((p) => p.rules === rules)); const isAny = coveredBy(store.packs);
  const missed = new Set(store.misses.map((m) => m.id));
  const open = rankTop(cards, top).filter((c) => !missed.has(c.id) && !isCurrent(c));
  return [...byTurns(open.filter((c) => !isAny(c))), ...byTurns(open.filter(isAny))].slice(0, max);
}

/** 작성 안내가 고른 검색어(진짜 자동완성)를 카드에 붙인다. 기사 검색과 각도의 검색어로 쓴다. */
function withSearchTargets(cards, guides, board) {
  const list = Array.isArray(guides) ? guides : [];
  const byId = new Map(list.map((g) => [g.id, g])); const byUrl = new Map(list.flatMap((g) => (Array.isArray(g.urls) ? g.urls : []).map((u) => [u, g])));
  const rows = new Map((board.candidates || []).map((c) => [c.id, c]));
  return cards.map((card) => {
    const hit = byId.get(card.id) || card.urls.map((u) => byUrl.get(u)).find(Boolean);
    const targets = hit && hit.guide && Array.isArray(hit.guide.searchTargets) ? hit.guide.searchTargets.filter((t) => typeof t === 'string') : [];
    return { ...card, sources: (rows.get(card.id) || {}).sources || [], searchTargets: targets.slice(0, 3) };
  });
}

/** 카드를 하나씩 동시에 짓는다. 시간 상한이 지나거나 한도에 닿으면 새 카드를 시작하지 않는다. */
async function generatePacks(cards, { concurrency, budgetMs, material, packFor, rules, now = Date.now, log = () => {} }) {
  const startedAt = now(); const stamp = iso(startedAt);
  const made = []; const missed = []; let next = 0; let skipped = 0; let failed = 0; let rateLimited = false;
  const stop = () => { skipped += cards.length - next; next = cards.length; };
  async function worker() {
    while (next < cards.length) {
      if (now() - startedAt >= budgetMs) { stop(); return; }
      const card = cards[next++];
      try {
        const { pack, dropped, provider } = await packFor(await material(card));
        if (!pack) { missed.push(card.id); log(`  - ${card.keyword} 묶음 없음 (${dropped.join(', ') || '답이 비었음'})`); continue; }
        made.push({ id: card.id, keyword: card.keyword, category: card.category, urls: card.urls, pack, at: stamp, rules, provider });
        log(`  ✚ ${card.category} · ${card.keyword} → 각도 ${pack.angles.length} · 제목 ${pack.angles.flatMap((a) => a.titles).length} · 말 ${pack.hooks.length}${dropped.length ? ` (탈락 ${dropped.length})` : ''}`);
      } catch (error) {
        failed += 1; log(`  !! 묶음 실패(다음 회차에 다시): ${String((error && error.message) || error).slice(0, 160)}`);
        if (isRateLimitError(error)) { rateLimited = true; stop(); }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, cards.length)) }, worker));
  return { made, missed, failed, skipped, rateLimited };
}

/** 묶음의 제목을 제목 창고 항목으로 — 각도마다 첫 제목이 먼저 오게 줄 세운다(앱은 앞의 한두 개만 쓴다). */
function titleEntries(made) {
  return made.map((row) => ({
    id: row.id, keyword: row.keyword, category: row.category, urls: row.urls, provider: row.provider, at: row.at, rules: row.rules, rejected: 0,
    titles: [0, 1].flatMap((i) => row.pack.angles.map((angle) => angle.titles[i]).filter(Boolean)),
  }));
}

/** 제목 창고 — 낡았거나 판에 없는 항목을 치우고, 새 묶음의 제목이 같은 카드 · 같은 원문의 옛 제목을 대신한다. */
function mergeTitles(store, made, board, nowMs) {
  const fresh = titleEntries(made);
  const ids = new Set(fresh.map((e) => e.id)); const urls = new Set(fresh.flatMap((e) => e.urls));
  const kept = dropMisfitEntries(pruneEntries(freshEntries(store, nowMs), board, nowMs), board);
  return [...kept.filter((e) => !ids.has(e.id) && !(Array.isArray(e.urls) && e.urls.some((u) => urls.has(u)))), ...fresh];
}

function mergePacks(store, { made, missed }, nowMs) {
  const madeIds = new Set(made.map((p) => p.id)); const missedIds = new Set(missed);
  return { packs: [...store.packs.filter((p) => !madeIds.has(p.id)), ...made], misses: [...store.misses.filter((m) => !madeIds.has(m.id) && !missedIds.has(m.id)), ...missed.map((id) => ({ id, at: iso(nowMs) }))] };
}

/** 네이버 뉴스 검색. 한도가 끝나면 그 회차는 기사 없이 원문만으로 간다(그 뒤로는 부르지 않는다). */
function newsSearch(fetchNews, env, log = console.log) {
  let closed = false;
  return async (query) => {
    if (closed) return [];
    try {
      const res = await fetchNews(`${NEWS_URL}?display=20&sort=sim&query=${encodeURIComponent(query)}`, { headers: { 'X-Naver-Client-Id': env.NAVER_CLIENT_ID || '', 'X-Naver-Client-Secret': env.NAVER_CLIENT_SECRET || '' } });
      if (res.ok) return (await res.json()).items || [];
      if (res.status === 429 || res.status === 401 || res.status === 403) { closed = true; log(`  · 기사 검색 멈춤(HTTP ${res.status}) — 이번 회차는 원문만으로 짓는다`); }
      return [];
    } catch (error) { closed = true; log(`  · 기사 검색 멈춤: ${String((error && error.message) || error).slice(0, 120)}`); return []; }
  };
}

async function main() {
  const paths = { board: arg('board'), guides: arg('guides'), store: arg('store'), titles: arg('titles') };
  if (Object.values(paths).some((p) => !p)) { console.error('--board --guides --store --titles 가 모두 필요합니다.'); process.exit(2); }
  const board = readJson(paths.board);
  if (!board || !Array.isArray(board.candidates)) throw new Error(`벤치마크 판을 읽지 못했습니다: ${paths.board}`);
  require('ts-node/register/transpile-only');
  const { packForCard, PACK_RULES, PACK_MODEL } = require('../src/utils/homefeed/angle-pack');
  const { naverApiFetch } = require('../src/utils/naver-api-hub');
  const nowMs = Date.now();
  const store = prunePacks(readJson(paths.store), board, nowMs);
  const targets = withSearchTargets(pickPackTargets(cardsForGuides(board), store, PACK_RULES, { top: Math.max(0, Number(arg('top')) || 300), max: Math.max(1, Number(arg('max')) || 26) }), (readJson(paths.guides) || {}).guides, board);
  console.log(`각도 묶음 대상 ${targets.length}장 (창고 ${store.packs.length} · 통과 못 함 대기 ${store.misses.length}) · ${PACK_MODEL}`);
  const search = newsSearch(naverApiFetch, process.env);
  const result = await generatePacks(targets, {
    concurrency: Math.max(1, Number(arg('concurrency')) || 4), budgetMs: (Number(arg('budget-min')) || 40) * 60_000,
    material: (card) => materialFor(card, { search }), packFor: (material) => packForCard(material), rules: PACK_RULES, log: console.log,
  });
  const merged = mergePacks(store, result, nowMs);
  atomicWrite(paths.store, { schemaVersion: 1, generatedAt: iso(Date.now()), rules: PACK_RULES, model: PACK_MODEL, ...merged });
  const titles = readJson(paths.titles) || {};
  const entries = mergeTitles(titles, result.made, board, nowMs);
  atomicWrite(paths.titles, { ...titles, generatedAt: iso(Date.now()), provider: (result.made[0] || {}).provider || titles.provider || '', total: entries.length, entries, misses: [] });
  console.log(`새 묶음 ${result.made.length}/${targets.length}장 · 통과 못 함 ${result.missed.length}장 · 창고 ${merged.packs.length}장`);
  const summary = arg('summary');
  if (summary) atomicWrite(summary, guideRunSummary({ asked: targets.length, made: result.made.length, missed: result.missed.length, failed: result.failed, rateLimited: result.rateLimited, skipped: result.skipped }));
}

module.exports = { prunePacks, byTurns, pickPackTargets, withSearchTargets, generatePacks, titleEntries, mergeTitles, mergePacks, newsSearch, GRACE_MS, MISS_RETRY_MS };

if (require.main === module) main().catch((error) => { console.error('각도 묶음 창고 실패:', error); process.exit(1); });
