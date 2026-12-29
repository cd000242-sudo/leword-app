/**
 * Real document counts measured before NAVER's `total` stops at 200 (2027-01-25). From that day a count above 200 can no longer be
 * asked for, so the last real one is kept with its day: data/doc-ledger.json, written by scripts/doc-ledger.cjs.
 *
 * Measured on 14,885 words counted more than once in October-December 2026: 93% stay within 20% after four weeks, 68% after nine or
 * more, and fewer than 5% double or halve. The count is always handed on with the day it was measured.
 * NAVER counts "엔진오일 교체주기" and "엔진오일교체주기" the same (8 of 8 pairs), so spaces are not part of the key.
 */
import * as fs from 'fs';
import * as path from 'path';
import { SEARCH_TOTAL_CAP, searchLimitsApply } from './naver-search-limits';

/** Past this age the old number says too little about today. */
export const LEDGER_DAYS = 180;
const DAY_MS = 86_400_000;

export interface LedgerCount {
  total: number;
  measuredAt: string;
  measuredAtMs: number;
}

type LedgerFile = { schemaVersion?: number; words?: Record<string, [number, number]> };

let loadedFrom = '';
let words: Record<string, [number, number]> = {};

/** src/utils and dist/utils are both two levels below the project root, inside the packed app as well. */
const ledgerFile = (): string => process.env['LEWORD_DOC_LEDGER_FILE'] || path.join(__dirname, '..', '..', 'data', 'doc-ledger.json');

export const ledgerKey = (keyword: unknown): string =>
  String(keyword ?? '').normalize('NFKC').replace(/["“”„‟«»＂\s]+/g, '').toLowerCase();

function load(): Record<string, [number, number]> {
  const file = ledgerFile();
  if (loadedFrom === file) return words;
  loadedFrom = file;
  words = {};
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as LedgerFile;
    if (raw?.schemaVersion === 1 && raw.words && typeof raw.words === 'object') words = raw.words;
  } catch (error) {
    // Without the ledger big words read as "200 or more"; nothing is made up in its place.
    console.warn(`[doc-ledger] 문서수 장부를 읽지 못했습니다: ${(error as Error)?.message || error}`);
  }
  return words;
}

export function resetDocumentCountLedger(): void {
  loadedFrom = '';
  words = {};
}

/** The last real count of a word that NAVER would now answer with "200". null = never measured, or too long ago. */
export function ledgerCount(keyword: unknown, now: number = Date.now()): LedgerCount | null {
  if (!searchLimitsApply(now)) return null;
  const key = ledgerKey(keyword);
  const list = load();
  const entry = key && Object.prototype.hasOwnProperty.call(list, key) ? list[key] : null;
  if (!Array.isArray(entry)) return null;
  const [total, day] = entry;
  const text = String(day);
  const measuredAtMs = Date.parse(`${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}T00:00:00+09:00`);
  if (!Number.isFinite(total) || total < SEARCH_TOTAL_CAP || !Number.isFinite(measuredAtMs)) return null;
  if (now - measuredAtMs > LEDGER_DAYS * DAY_MS) return null;
  return { total, measuredAtMs, measuredAt: new Date(measuredAtMs).toISOString() };
}

/**
 * Is this count recent enough to use? Normally the caller's own rule (24 hours, 14 days...). Once `total` is capped a count of 200 or
 * more cannot be measured again, so the ledger's age limit applies to it instead.
 */
export function countStillUsable(count: unknown, measuredAt: unknown, maxAgeMs: number, now: number = Date.now()): boolean {
  const age = now - Date.parse(String(measuredAt ?? ''));
  if (!Number.isFinite(age) || age < 0) return false;
  if (age < maxAgeMs) return true;
  return searchLimitsApply(now) && Number(count) >= SEARCH_TOTAL_CAP && age <= LEDGER_DAYS * DAY_MS;
}
