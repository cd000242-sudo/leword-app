/**
 * How many searches a NAVER key made today, kept as a file with one byte per search. A file size survives a crash, needs no lock,
 * and is right for several programs at once: LEWORD and Orbit write to the same folder, because one key may serve both.
 *
 * From 2027-01-25 a key answers 5,000 searches a day. Programs stop at 4,800, so that the last ones are left for hand-made searches.
 * In a scheduled job the workflow names the file (LEWORD_SEARCH_COUNT_FILE) and says what the day still allows
 * (LEWORD_SEARCH_DAY_LEFT, see scripts/lib/naver-search-day.cjs). scripts/lib/naver-search-count.cjs is the same for plain scripts.
 */
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isSearchUrl, searchLimitsApply } from './naver-search-limits';

export const SEARCH_DAY_STOP = 4_800;
const DAY_MS = 86_400_000;
const FILE_NAME = /^(\d{8})-[0-9a-f]{12}$/;

export const searchDay = (now: number = Date.now()): string => new Date(now + 9 * 3_600_000).toISOString().slice(0, 10).replace(/-/g, '');

/** Shared by the programs on this computer. Null while tests run without a folder of their own. */
function countFolder(): string | null {
  const chosen = process.env['LEWORD_SEARCH_COUNT_DIR'];
  if (chosen) return chosen;
  if (process.env['VITEST']) return null;
  const base = process.env['LOCALAPPDATA'] || (process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support') : path.join(os.homedir(), '.local', 'share'));
  return path.join(base, 'leaderspro', 'naver-search');
}

function countFile(keyId: string, now: number): string | null {
  const named = process.env['LEWORD_SEARCH_COUNT_FILE'];
  if (named) return named;
  const folder = keyId ? countFolder() : null;
  return folder && path.join(folder, `${searchDay(now)}-${createHash('sha256').update(keyId).digest('hex').slice(0, 12)}`);
}

const sizeOf = (file: string): number => { try { return fs.statSync(file).size; } catch { return 0; } };

export function searchesToday(keyId: string, now: number = Date.now()): number {
  const file = countFile(keyId.trim(), now);
  return file ? sizeOf(file) : 0;
}

function dayStop(): number {
  if (!process.env['LEWORD_SEARCH_COUNT_FILE']) return SEARCH_DAY_STOP;
  const left = process.env['LEWORD_SEARCH_DAY_LEFT'];
  return left !== undefined && left !== '' && Number.isFinite(Number(left)) ? Number(left) : Infinity;
}

function dropOldDays(folder: string, now: number): void {
  for (const name of fs.readdirSync(folder)) {
    const day = FILE_NAME.exec(name)?.[1];
    if (day && day < searchDay(now - 3 * DAY_MS)) fs.rmSync(path.join(folder, name), { force: true });
  }
}

let warnedFor = '';
/** Counts one search and says whether it may be made. Only NAVER search counts; a disk that cannot be written never stops a search. */
export function takeSearch(url: string, keyId: string, now: number = Date.now()): boolean {
  if (!isSearchUrl(url)) return true;
  const file = countFile(String(keyId || '').trim(), now);
  if (!file) return true;
  const made = sizeOf(file);
  if (searchLimitsApply(now) && made >= dayStop()) {
    if (warnedFor !== file) console.warn(`[네이버 검색] 오늘 ${made.toLocaleString('ko-KR')}번을 검색해서 내일까지 멈춥니다. (하루 5,000번까지)`);
    warnedFor = file;
    return false;
  }
  try {
    if (made === 0) { fs.mkdirSync(path.dirname(file), { recursive: true }); if (!process.env['LEWORD_SEARCH_COUNT_FILE']) dropOldDays(path.dirname(file), now); }
    fs.appendFileSync(file, '.');
  } catch { /* counting is a courtesy; NAVER still says when the day is over */ }
  return true;
}
