'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { candidateCount, countsInBoard, ledgerCount, ledgerText, mergeCounts, trueCount } = require('./lib/doc-ledger.cjs');

const AFTER = Date.parse('2027-02-01T12:00:00+09:00');

test('"200 or more" stays unknown on the way to the board, a failed request does not', () => {
  assert.equal(candidateCount({ documentCount: null, documentCountCapped: true }), null);
  assert.equal(candidateCount({ documentCount: null }), 0);
  assert.equal(candidateCount({ documentCount: 4300 }), 4300);
  assert.equal(candidateCount({}), null);
});

test('the newest real count wins, and nothing small, broken or measured after the cap gets in', () => {
  const start = { 가을단풍: [5000, 20261201] };
  const { words, added, renewed } = mergeCounts(start, [
    { keyword: '가을 단풍', docs: 5200, at: '2026-12-29T01:00:00Z' },
    { keyword: '가을단풍', docs: 4000, at: '2026-11-01T01:00:00Z' },
    { keyword: '겨울 바다', docs: 900, at: '2026-12-29T16:00:00Z' },
    { keyword: '작은 말', docs: 199, at: '2026-12-29T01:00:00Z' },
    { keyword: '늦은 말', docs: 200, at: '2027-01-25T07:00:00Z' },
    { keyword: '못 잰 말', docs: null, at: '2026-12-29T01:00:00Z' },
    { keyword: '때 모름', docs: 900, at: null },
  ]);
  assert.deepEqual(words, { 가을단풍: [5200, 20261229], 겨울바다: [900, 20261230] });
  assert.deepEqual([added, renewed], [1, 1]);
  assert.deepEqual(start, { 가을단풍: [5000, 20261201] });
});

test('counts are read out of any published board, however deep, with their own time first', () => {
  const board = { publishedAt: '2026-12-28T00:00:00Z', rows: [
    { keyword: 'ㄱ', documentCount: 10, documentCountMeasuredAt: '2026-12-27T00:00:00Z', keywordPool: [{ keyword: 'ㄴ', documentCount: 20 }] },
    { keyword: 'ㄷ', docs: 30, volume: 5 }, { keyword: 'ㄹ', documentCount: null }, { keyword: 'ㅁ', documentCount: 40, isDocumentCountEstimated: true },
  ] };
  assert.deepEqual(countsInBoard(board), [
    { keyword: 'ㄱ', docs: 10, at: '2026-12-27T00:00:00Z' }, { keyword: 'ㄴ', docs: 20, at: '2026-12-28T00:00:00Z' }, { keyword: 'ㄷ', docs: 30, at: '2026-12-28T00:00:00Z' },
  ]);
});

test('the file reads back the same, and speaks only once the cap is in force', () => {
  const words = { 가을단풍: [5200, 20261229], 겨울바다: [900, 20260101] };
  assert.deepEqual(JSON.parse(ledgerText(words, 'x')).words, words);
  assert.equal(ledgerCount(words, '가을 단풍', Date.parse('2027-01-20T00:00:00Z')), null);
  assert.deepEqual(ledgerCount(words, '가을 단풍', AFTER), { docs: 5200, at: '2026-12-28T15:00:00.000Z' });
  assert.equal(ledgerCount(words, '겨울 바다', AFTER), null);
});

test('the command puts the three sources together and never makes the ledger smaller', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-ledger-'));
  const write = (name, value) => { const file = path.join(dir, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); return file; };
  const at = new Date(Date.now() - 3_600_000).toISOString();
  const inventory = write('inventory.json', { entries: { a: { keyword: '가', documentCount: 300, measuredAt: at } } });
  write('measured/one.json', { 나: [400, at] });
  write('site/board.json', { builtAt: at, rows: [{ keyword: '다', documentCount: 500 }] });
  const out = write('ledger.json', { schemaVersion: 1, words: { 라: [600, 20261201] } });
  const run = () => execFileSync(process.execPath, [path.join(__dirname, 'doc-ledger.cjs'), `--inventory=${inventory}`, `--measured=${path.join(dir, 'measured')}`, `--site=${path.join(dir, 'site')}`, `--out=${out}`], { encoding: 'utf8' });
  assert.match(run(), /장부 1 → 4개/);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(out, 'utf8')).words), ['가', '나', '다', '라']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('2027-01-25 부터 200 은 문서수가 아니다: 장부의 수와 센 날, 없으면 빈칸', () => {
  const after = Date.parse('2027-01-26T09:00:00+09:00');
  const ledger = { 겨울여행: [81234, 20270120] };
  assert.deepEqual(trueCount(ledger, '겨울 여행', 200, after), { documentCount: 81234, docsAt: '2027-01-19T15:00:00.000Z' });
  assert.deepEqual(trueCount(ledger, '새 말', 200, after), { documentCount: null });
  assert.deepEqual(trueCount(ledger, '작은 말', 37, after), { documentCount: 37 });
  assert.deepEqual(trueCount(ledger, '겨울 여행', undefined, after).documentCount, 81234, '워커가 비워 보내도 장부로 채운다');
  const before = Date.parse('2027-01-20T09:00:00+09:00');
  assert.deepEqual(trueCount(ledger, '겨울 여행', 90000, before), { documentCount: 90000 });
  assert.deepEqual(trueCount(ledger, '겨울 여행', undefined, before), { documentCount: null });
});
