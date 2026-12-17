/**
 * 홈판 상위 이력 블로그(2026-10-27 사장님 "알고리즘 철저히 분석해서 진행").
 *
 * 25일치 실측(어드바이저 홈판 상위 381편 × 판 원문 28,574편)에서 홈판 상위를 가른 가장 강한 신호는 블로그 이력이었다 —
 * 발행 전에 상위 경험이 없던 블로그 0.09% · 1~2회 0.57% · 3회 이상 2.93%(32배). 상위 글의 절반을 12개 블로그가 냈다.
 * 판 수집(CI)은 블로그별 상위 횟수와 공개 글 대조용 키만 읽는다.
 * 수동 파일 생성과 소유자 PC의 자동 발행은 동일한 자료 변환을 사용한다.
 *
 *   node scripts/homefeed-top-blogs.cjs [--advisor=<advisor-daily 폴더>] [--out=data/homefeed-top-blogs.json]
 */
'use strict';
const fs = require('fs');
const path = require('path');

const arg = (name, fallback) => { const f = process.argv.find((a) => a.startsWith(`--${name}=`)); return f ? f.slice(name.length + 3) : fallback; };
// Only the manual local exporter needs TS. The CI readers below do not load
// either the desktop runtime or the source Advisor data.
function exporter() {
  require('ts-node/register/transpile-only');
  return require('../src/utils/advisor/homefeed-top-blogs.ts');
}
const blogOf = url => exporter().blogOfUrl(url);
const topBlogsFromDailies = dailies => exporter().topBlogsFromDailies(dailies);

/** 판 수집이 읽는 꼴 — 블로그 → 상위 횟수(지금 이전). 파일이 없거나 깨졌으면 빈 Map(예전 규칙 그대로). */
function readTopBlogs(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const map = new Map();
    for (const [blog, days] of Object.entries((j && j.blogs) || {})) if (Array.isArray(days) && days.length) map.set(String(blog).toLowerCase(), days.length);
    return map;
  } catch { return new Map(); }
}

/** A board must never forward the original document or extra fields from it.
 * Only yesterday and the six previous KST reporting days are eligible. */
function readPublicRankKeys(file, now) {
  let source;
  try { source = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; }
  const dayMs = 86400000;
  const today = Math.floor((Date.parse(now) + 9 * 3600000) / dayMs) * dayMs;
  if (!Number.isFinite(today) || source?.source !== 'creator-advisor homefeed top'
      || !Array.isArray(source.publicRankKeys) || source.publicRankKeys.length > 140) return [];
  const positions = new Set(), posts = new Set(), keys = [];
  for (const row of source.publicRankKeys) {
    if (!row || typeof row !== 'object') continue;
    const { hash, day, rank } = row;
    if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)
        || typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)
        || !Number.isInteger(rank) || rank < 1 || rank > 20) continue;
    const time = Date.parse(day);
    if (!(time < today && time >= today - 7 * dayMs) || new Date(time).toISOString().slice(0,10) !== day) continue;
    if (positions.has(day + '/' + rank) || posts.has(day + hash)) continue;
    positions.add(day + '/' + rank);
    posts.add(day + hash);
    keys.push({ hash, day, rank });
  }
  return keys.sort((a,b) => b.day.localeCompare(a.day) || a.rank - b.rank);
}

function main() {
  const dir = arg('advisor', path.join(process.env.APPDATA || '', 'blogger-admin-panel', 'advisor-daily'));
  const out = arg('out', path.join(__dirname, '..', 'data', 'homefeed-top-blogs.json'));
  const files = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  const dailies = files.map((f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; } });
  const payload = exporter().topBlogsPayload(dailies, new Date());
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(payload, null, 1) + '\n', 'utf8');
  console.log(`홈판 상위 이력: 블로그 ${payload.blogCount}곳 · 글 ${payload.postCount}편 (${payload.window.from} ~ ${payload.window.to}) → ${out}`);
}

module.exports = { topBlogsFromDailies, readTopBlogs, readPublicRankKeys, blogOf };
if (require.main === module) main();
