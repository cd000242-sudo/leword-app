import { describe, expect, it } from 'vitest';
import { createDirectSerpReader } from '../direct-serp-fetch';

const page = 'x'.repeat(30_000);
const answer = (status: number, body = page) => ({ ok: status < 400, status, text: async () => body }) as unknown as Response;

function readerFor(answers: Array<Response | Error>) {
  let calls = 0;
  const fetcher = (async () => {
    const next = answers[Math.min(calls, answers.length - 1)];
    calls += 1;
    if (next instanceof Error) throw next;
    return next;
  }) as unknown as typeof fetch;
  return { reader: createDirectSerpReader({ fetcher, gapMs: 0 }), calls: () => calls };
}

describe('direct result page reader', () => {
  it('returns the raw page in the shape the judging code already reads', async () => {
    const { reader } = readerFor([answer(200)]);
    expect(await reader.fetch('https://example.test/')).toEqual({ ok: true, body: page, status: '200' });
  });

  it('a small notice is not a result page, so nothing is concluded from it', async () => {
    const { reader } = readerFor([answer(200, 'sorry')]);
    const result = await reader.fetch('https://example.test/');
    expect(result.ok).toBe(false);
    expect(result.rateLimited).toBeUndefined();
  });

  it('three refusals in a row end the run without knocking again', async () => {
    const { reader, calls } = readerFor([answer(429)]);
    for (let i = 0; i < 3; i += 1) expect((await reader.fetch('https://example.test/')).rateLimited).toBe(true);
    expect((await reader.fetch('https://example.test/')).quotaBlocked).toBe(true);
    expect(calls()).toBe(3);
    expect(reader.stats()).toEqual({ pages: 3, refusals: 3 });
  });

  it('a page in between starts the count again', async () => {
    const { reader } = readerFor([answer(429), answer(429), answer(200), answer(429), answer(200)]);
    const seen = [];
    for (let i = 0; i < 5; i += 1) seen.push((await reader.fetch('https://example.test/')).ok);
    expect(seen).toEqual([false, false, true, false, true]);
  });

  it('a broken connection is a failure, not a crash', async () => {
    const { reader } = readerFor([new Error('terminated')]);
    expect(await reader.fetch('https://example.test/')).toEqual({ ok: false, body: '', error: 'terminated' });
  });
});
