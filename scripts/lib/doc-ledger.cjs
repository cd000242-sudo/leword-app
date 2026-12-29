/**
 * The ledger of real document counts for the plain scripts: reading it after 2027-01-25, and putting it together before.
 * The app reads the same file through src/utils/document-count-ledger.ts (the reasons and the measurements are written there).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { SEARCH_TOTAL_CAP, searchLimitsApply } = require('./naver-search-limits.cjs');

const LEDGER_DAYS = 180;
const DAY = 86_400_000;
/** From this moment NAVER's `total` stops at 200: a 200 measured later is not a count. */
const LAST_REAL_COUNT = Date.parse('2027-01-25T16:00:00+09:00');
const LEDGER_FILE = path.join(__dirname, '..', '..', 'data', 'doc-ledger.json');

const ledgerKey = (keyword) => String(keyword ?? '').normalize('NFKC').replace(/["“”„‟«»＂\s]+/g, '').toLowerCase();
const dayNumber = (ms) => Number(new Date(ms + 9 * 3_600_000).toISOString().slice(0, 10).replace(/-/g, ''));
const dayStart = (day) => { const text = String(day); return Date.parse(`${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}T00:00:00+09:00`); };

function readLedger(file = process.env.LEWORD_DOC_LEDGER_FILE || LEDGER_FILE) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return raw?.schemaVersion === 1 && raw.words && typeof raw.words === 'object' ? raw.words : {};
  } catch { return {}; }
}

/** { docs, at } or null. Silent until the cap is in force. */
function ledgerCount(words, keyword, now = Date.now()) {
  if (!searchLimitsApply(now)) return null;
  const key = ledgerKey(keyword);
  const entry = key && Object.hasOwn(words, key) ? words[key] : null;
  if (!Array.isArray(entry)) return null;
  const at = dayStart(entry[1]);
  if (!(entry[0] >= SEARCH_TOTAL_CAP) || !Number.isFinite(at) || now - at > LEDGER_DAYS * DAY) return null;
  return { docs: entry[0], at: new Date(at).toISOString() };
}

/**
 * What a count passed on by a server is worth: the servers hand on NAVER's `total`, which stops at 200 from 2027-01-25.
 * { documentCount, docsAt? }: the live count up to 199, else the ledger's with its day, else null.
 */
function trueCount(words, keyword, answer, now = Date.now()) {
  const live = Number.isFinite(answer) ? answer : null;
  if (!searchLimitsApply(now) || (live !== null && live < SEARCH_TOTAL_CAP)) return { documentCount: live };
  const past = ledgerCount(words, keyword, now);
  return past ? { documentCount: past.docs, docsAt: past.at } : { documentCount: null };
}

/**
 * The count a candidate brings to the board batch. A failed request stays 0, which the gate drops as "not measured"; a word that
 * NAVER only calls "200 or more" stays null, which the gate judges by its seat alone.
 */
function candidateCount(row) {
  if (row.documentCountCapped === true) return null;
  const count = Number(row.documentCount);
  return Number.isFinite(count) ? count : null;
}

/** The twin of countStillUsable in src/utils/document-count-ledger.ts: a count that can no longer be measured again is kept for LEDGER_DAYS. */
function countStillUsable(count, measuredAt, maxAgeMs, now = Date.now()) {
  const age = now - Date.parse(String(measuredAt ?? ''));
  if (!Number.isFinite(age) || age < 0) return false;
  return age < maxAgeMs || (searchLimitsApply(now) && Number(count) >= SEARCH_TOTAL_CAP && age <= LEDGER_DAYS * DAY);
}

/**
 * Newer measurements over older ones, in a new object. Small counts are left out: NAVER still answers those.
 * `measured`: [{ keyword, docs, at }]
 */
function mergeCounts(words, measured) {
  const next = { ...words };
  let added = 0;
  let renewed = 0;
  for (const { keyword, docs, at } of measured) {
    const key = ledgerKey(keyword);
    const ms = Date.parse(at);
    if (!key || !Number.isFinite(docs) || docs < SEARCH_TOTAL_CAP || !Number.isFinite(ms) || ms >= LAST_REAL_COUNT) continue;
    const day = dayNumber(ms);
    const before = Object.hasOwn(next, key) ? next[key] : null;
    if (before && (before[1] > day || (before[1] === day && before[0] === docs))) continue;
    if (before) renewed += 1; else added += 1;
    next[key] = [docs, day];
  }
  return { words: next, added, renewed };
}

/** Every { keyword, documentCount | docs, ...measured time } found anywhere in a published board. */
function countsInBoard(board) {
  const found = [];
  const boardTime = board?.publishedAt ?? board?.builtAt ?? board?.updatedAt ?? null;
  const visit = (node) => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node !== 'object') return;
    const docs = typeof node.documentCount === 'number' ? node.documentCount : node.docs;
    const keyword = node.keyword ?? node.coreKeyword;
    if (typeof keyword === 'string' && typeof docs === 'number' && !node.isDocumentCountEstimated) {
      found.push({ keyword, docs, at: node.documentCountMeasuredAt ?? node.measuredAt ?? boardTime });
    }
    Object.values(node).forEach(visit);
  };
  visit(board);
  return found;
}

/** One word per line: the file changes daily, and a line per word keeps each change small in git. */
function ledgerText(words, builtAt) {
  const lines = Object.keys(words).sort().map((key) => `${JSON.stringify(key)}:${JSON.stringify(words[key])}`);
  return `{"schemaVersion":1,"builtAt":${JSON.stringify(builtAt)},"words":{\n${lines.join(',\n')}\n}}\n`;
}

module.exports = { LEDGER_DAYS, LAST_REAL_COUNT, LEDGER_FILE, ledgerKey, readLedger, ledgerCount, trueCount, candidateCount, countStillUsable, mergeCounts, countsInBoard, ledgerText };
