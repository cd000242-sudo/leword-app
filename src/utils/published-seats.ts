/**
 * The first pages the site opened itself (https://leaderspro.kr/data/seat-now.json), read by the app.
 * The site and the app must say the same thing about the same word, so the trust window and the wording follow
 * spa/src/lib/seatNow.mjs. Nothing here promises a rank: every sentence is what was on that page.
 */
import { MIN_FOR_RATE, type SeatRecord } from './leword-proof';

export type SeatGroup = 'small' | 'open' | 'narrow' | 'quiet' | 'shut';

export interface PublishedSeat {
  group: SeatGroup;
  label: string;
  /** One sentence of measured fact. */
  proof: string;
  at: string;
}

export const SEAT_LABEL: Readonly<Record<SeatGroup, string>> = {
  small: '작은 블로그가 오른 자리',
  open: '새 글 자리 있음',
  narrow: '자리 좁음',
  quiet: '이번 주 쓴 사람 없음',
  shut: '새 글 못 올라감',
};

const HOUR = 3_600_000;
/** Older than this, a first page may have changed. The site hides it, so does the app. */
export const SEAT_TRUST_MS = 48 * HOUR;
/** Before the own posts say otherwise: proof by a small blog, then a page with posts of this week, then a page nobody wrote for. */
export const DEFAULT_SEAT_ORDER: readonly SeatGroup[] = ['small', 'open', 'narrow', 'quiet'];
const UNMEASURED_PLACE = DEFAULT_SEAT_ORDER.length - 1;
const SHUT_PLACE = DEFAULT_SEAT_ORDER.length;

export const seatKey = (keyword: unknown): string => String(keyword || '').replace(/\s+/g, '').toLowerCase();

function proofOf(raw: any, group: SeatGroup): string {
  if (group === 'small') {
    return `하루 ${Math.max(1, raw.small.visitors).toLocaleString('ko-KR')}명 오는 블로그가 글을 쓴 지 ${Math.max(1, raw.small.age)}일 안에 첫 화면에 올렸습니다.`;
  }
  if (group === 'open' || group === 'narrow') return `이번 주에 쓴 블로그 글 ${raw.week}개가 첫 화면에 있습니다.`;
  if (group === 'shut') return '이번 주에 쓴 글이 있지만 첫 화면에는 없습니다.';
  return '이번 주에 쓴 블로그 글이 첫 화면에 없습니다.';
}

export function parsePublishedSeats(data: any, now: number): Map<string, PublishedSeat> {
  const out = new Map<string, PublishedSeat>();
  if (data?.schemaVersion !== 1 || !data.seats || typeof data.seats !== 'object') return out;
  for (const [keyword, raw] of Object.entries<any>(data.seats)) {
    const age = now - Date.parse(raw?.at ?? '');
    if (!['open', 'narrow', 'quiet', 'shut'].includes(raw?.seat) || !(age > -HOUR && age < SEAT_TRUST_MS)) continue;
    const proven = raw.seat === 'open' || raw.seat === 'narrow';
    const small = proven && typeof raw.small?.visitors === 'number' && typeof raw.small?.age === 'number';
    const group: SeatGroup = small ? 'small' : raw.seat;
    out.set(seatKey(keyword), { group, label: SEAT_LABEL[group], proof: proofOf(raw, group), at: raw.at });
  }
  return out;
}

/**
 * The order in which the app picks seats, corrected by the user's own posts.
 * Only kinds of seat with enough measured posts change places, and only among themselves: two lucky posts must not
 * push aside a kind that was never tried.
 */
export function ownSeatOrder(record: readonly SeatRecord[]): SeatGroup[] {
  const rates = new Map(record.filter((row) => row.measured >= MIN_FOR_RATE).map((row) => [row.seat, row.won / row.measured]));
  const tried = DEFAULT_SEAT_ORDER.filter((group) => rates.has(SEAT_LABEL[group]));
  const best = [...tried].sort((a, b) => rates.get(SEAT_LABEL[b])! - rates.get(SEAT_LABEL[a])! || tried.indexOf(a) - tried.indexOf(b));
  return DEFAULT_SEAT_ORDER.map((group) => (rates.has(SEAT_LABEL[group]) ? best.shift()! : group));
}

/** Smaller comes first. Not measured stands with the pages nobody wrote for; a shut page is last. */
export function seatPlace(seat: PublishedSeat | undefined, order: readonly SeatGroup[] = DEFAULT_SEAT_ORDER): number {
  if (!seat) return UNMEASURED_PLACE;
  return seat.group === 'shut' ? SHUT_PLACE : order.indexOf(seat.group);
}
