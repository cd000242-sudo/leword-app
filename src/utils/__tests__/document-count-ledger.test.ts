import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { countStillUsable, ledgerCount, resetDocumentCountLedger } from '../document-count-ledger';

const BEFORE = Date.parse('2027-01-20T12:00:00+09:00');
const AFTER = Date.parse('2027-02-01T12:00:00+09:00');
const DAY = 86_400_000;
let dir = '';

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-ledger-'));
  const file = path.join(dir, 'doc-ledger.json');
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, words: { 엔진오일교체주기: [505299, 20270120], 작은말: [120, 20270120], 옛말: [9000, 20260701] } }));
  process.env['LEWORD_DOC_LEDGER_FILE'] = file;
  resetDocumentCountLedger();
});
afterEach(() => {
  delete process.env['LEWORD_DOC_LEDGER_FILE'];
  resetDocumentCountLedger();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('document count ledger', () => {
  it('is silent until the cap is in force', () => {
    expect(ledgerCount('엔진오일교체주기', BEFORE)).toBeNull();
  });

  it('gives the last real count with the day it was measured, however the word is spaced', () => {
    const expected = { total: 505299, measuredAt: '2027-01-19T15:00:00.000Z' };
    expect(ledgerCount('엔진오일 교체주기', AFTER)).toMatchObject(expected);
    expect(ledgerCount('"엔진오일교체주기"', AFTER)).toMatchObject(expected);
  });

  it('leaves out words it does not know, words small enough to be asked again, and numbers that are too old', () => {
    expect([ledgerCount('모르는 말', AFTER), ledgerCount('작은말', AFTER), ledgerCount('옛말', AFTER), ledgerCount('constructor', AFTER)])
      .toEqual([null, null, null, null]);
  });

  it('answers "unknown" when the file is missing', () => {
    process.env['LEWORD_DOC_LEDGER_FILE'] = path.join(dir, 'nothing.json');
    expect(ledgerCount('엔진오일교체주기', AFTER)).toBeNull();
  });

  it('keeps the normal age rule, and lets only a count that cannot be measured again grow older', () => {
    const old = new Date(AFTER - 5 * DAY).toISOString();
    expect(countStillUsable(9000, new Date(AFTER - DAY / 2).toISOString(), DAY, AFTER)).toBe(true);
    expect(countStillUsable(9000, old, DAY, AFTER)).toBe(true);
    expect(countStillUsable(150, old, DAY, AFTER)).toBe(false);
    expect(countStillUsable(9000, new Date(BEFORE - 5 * DAY).toISOString(), DAY, BEFORE)).toBe(false);
    expect(countStillUsable(9000, new Date(AFTER - 200 * DAY).toISOString(), DAY, AFTER)).toBe(false);
    expect(countStillUsable(9000, undefined, DAY, AFTER)).toBe(false);
  });
});
