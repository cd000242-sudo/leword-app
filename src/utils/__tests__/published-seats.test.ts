import { describe, expect, it } from 'vitest';
import type { SeatRecord } from '../leword-proof';
import { DEFAULT_SEAT_ORDER, ownSeatOrder, parsePublishedSeats, SEAT_LABEL, seatPlace } from '../published-seats';

const NOW = Date.parse('2026-12-29T09:00:00Z');
const at = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const raw = (seat: string, more: object = {}) => ({ seat, week: 3, wrote: null, newest: 2, small: null, at: at(2), ...more });
const record = (seat: string, measured: number, won: number): SeatRecord => ({ seat, tracked: measured, measured, won, rate: measured >= 5 ? won / measured : null });

describe('the seats the site measured', () => {
  const seats = parsePublishedSeats({ schemaVersion: 1, seats: {
    '스마트 티비': raw('narrow', { small: { age: 3, visitors: 253 } }), a: raw('open'), b: raw('shut'), c: raw('quiet', { small: { age: 1, visitors: 9 } }),
    old: raw('open', { at: at(49) }), wrong: raw('great'),
  } }, NOW);

  it('keeps two days only and knows a word with or without its spaces', () => {
    expect([...seats.keys()]).toEqual(['스마트티비', 'a', 'b', 'c']);
    expect(parsePublishedSeats(null, NOW).size).toBe(0);
    expect(parsePublishedSeats({ schemaVersion: 2, seats: {} }, NOW).size).toBe(0);
  });

  it('a small blog on the page is the strongest proof, said as a fact', () => {
    expect(seats.get('스마트티비')).toMatchObject({ group: 'small', proof: '하루 253명 오는 블로그가 글을 쓴 지 3일 안에 첫 화면에 올렸습니다.' });
    expect(seats.get('c')!.group).toBe('quiet');
  });

  it('proof first, a shut page last, not measured in between', () => {
    expect(['스마트티비', 'a', 'none', 'b'].map((word) => seatPlace(seats.get(word)))).toEqual([0, 1, 3, 4]);
  });
});

describe('the order follows the results of the own posts', () => {
  it('stays as it is while fewer than five posts of a kind were measured', () => {
    expect(ownSeatOrder([])).toEqual(DEFAULT_SEAT_ORDER);
    expect(ownSeatOrder([record(SEAT_LABEL.narrow, 4, 4), record(SEAT_LABEL.open, 9, 0)])).toEqual(DEFAULT_SEAT_ORDER);
  });

  it('kinds with enough posts change places among themselves, the others keep theirs', () => {
    expect(ownSeatOrder([record(SEAT_LABEL.open, 10, 1), record(SEAT_LABEL.quiet, 5, 4)])).toEqual(['small', 'quiet', 'narrow', 'open']);
  });

  it('an equal result keeps the default order', () => {
    expect(ownSeatOrder([record(SEAT_LABEL.quiet, 10, 5), record(SEAT_LABEL.open, 6, 3)])).toEqual(DEFAULT_SEAT_ORDER);
  });
});
