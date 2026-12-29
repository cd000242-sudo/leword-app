#!/usr/bin/env node
/**
 * Puts the real document counts measured by every job into data/doc-ledger.json, until NAVER's `total` stops at 200 (2027-01-25 16:00).
 *
 *   node scripts/doc-ledger.cjs [--inventory=.today-picks-inventory/inventory.json] [--measured=.doc-measured] [--site=site/spa/public/data] [--out=data/doc-ledger.json]
 *
 * It asks NAVER nothing itself: the warehouse sweep of today-picks (scripts/today-picks-sweep.js) and the boards do the measuring.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { LAST_REAL_COUNT, LEDGER_FILE, countsInBoard, ledgerText, mergeCounts, readLedger } = require('./lib/doc-ledger.cjs');

const option = (name, fallback = '') => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const jsonFiles = (folder) => {
  try { return fs.readdirSync(folder, { withFileTypes: true }).filter((one) => one.isFile() && one.name.endsWith('.json')).map((one) => path.join(folder, one.name)); } catch { return []; }
};

const fromInventory = (file) => Object.values(readJson(file)?.entries ?? {}).map((one) => ({ keyword: one.keyword, docs: one.documentCount, at: one.measuredAt }));
/** Written by naver-blog-api.ts and affiliate-now when LEWORD_DOC_MEASURE_LOG is set: {"keyword":[docs,"time"]}. */
const fromLog = (file) => Object.entries(readJson(file) ?? {}).map(([keyword, entry]) => ({ keyword, docs: entry?.[0], at: entry?.[1] }));

function main(now = Date.now()) {
  if (now >= LAST_REAL_COUNT) { console.log('네이버가 문서수를 200에서 멈춘 뒤라 장부를 더 고치지 않습니다.'); return; }
  const out = path.resolve(option('out', LEDGER_FILE));
  const sources = [
    ['황금 재고', option('inventory') ? fromInventory(option('inventory')) : []],
    ['작업 기록', option('measured') ? jsonFiles(option('measured')).flatMap(fromLog) : []],
    ['발행된 판', option('site') ? jsonFiles(option('site')).flatMap((file) => countsInBoard(readJson(file))) : []],
  ];
  let words = readLedger(out);
  const before = Object.keys(words).length;
  for (const [name, measured] of sources) {
    const merged = mergeCounts(words, measured);
    words = merged.words;
    console.log(`${name}: 잰 말 ${measured.length.toLocaleString('ko-KR')}개 → 새로 ${merged.added.toLocaleString('ko-KR')} · 고침 ${merged.renewed.toLocaleString('ko-KR')}`);
  }
  const size = Object.keys(words).length;
  if (size < before || size === 0) throw new Error(`장부가 줄었거나 비었습니다(${before} → ${size}). 쓰지 않습니다.`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(`${out}.partial`, ledgerText(words, new Date(now).toISOString()), 'utf8');
  fs.renameSync(`${out}.partial`, out);
  console.log(`장부 ${before.toLocaleString('ko-KR')} → ${size.toLocaleString('ko-KR')}개 · 저장 ${path.relative(process.cwd(), out)}`);
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(`장부 만들기 실패: ${error?.message ?? error}`); process.exitCode = 1; }
}
module.exports = { main, fromInventory, fromLog };
