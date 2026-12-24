/**
 * Opens a Naver result page directly - no paid relay in between.
 *
 * Why: the relay account was closed (401 "Customer not found"), and the golden board has published nothing since 11/30.
 * The relay only handed back the raw page, so opening the same address gives the judging code the same material.
 * The result has the shape of brightDataFetch: verify() does not know who fetched the page.
 *
 * Manners: one page at a time, a pause between pages, and a refusal is an answer - three in a row end the run.
 */
export interface DirectSerpResult {
  ok: boolean;
  body: string;
  status?: string;
  rateLimited?: boolean;
  /** The caller stops the whole run on this one (same meaning as a used-up quota). */
  quotaBlocked?: boolean;
  error?: string;
}

export interface DirectSerpOptions {
  fetcher?: typeof fetch;
  gapMs?: number;
  timeoutMs?: number;
}

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  'Accept-Language': 'ko-KR,ko;q=0.9',
  Accept: 'text/html,application/xhtml+xml',
};
const MAX_REFUSALS_IN_A_ROW = 3;
/** A real result page is hundreds of KB; anything this small is a notice, not a result. */
const MIN_BODY_CHARS = 20_000;

const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/** One reader = one queue. The counters belong to the reader, so tests and runs do not share them. */
export function createDirectSerpReader(options: DirectSerpOptions = {}) {
  const fetcher = options.fetcher ?? fetch;
  const gapMs = options.gapMs ?? 1_200;
  const timeoutMs = options.timeoutMs ?? 25_000;
  let queue: Promise<unknown> = Promise.resolve();
  let pages = 0;
  let refusals = 0;
  let refusalsInARow = 0;

  async function open(url: string): Promise<DirectSerpResult> {
    if (refusalsInARow >= MAX_REFUSALS_IN_A_ROW) {
      return { ok: false, body: '', quotaBlocked: true, error: `refused ${MAX_REFUSALS_IN_A_ROW} times in a row` };
    }
    pages += 1;
    try {
      const response = await fetcher(url, { headers: HEADERS, signal: AbortSignal.timeout(timeoutMs) });
      const status = String(response.status);
      if (response.status === 403 || response.status === 429) {
        refusals += 1;
        refusalsInARow += 1;
        return { ok: false, body: '', status, rateLimited: true, error: `refused ${status}` };
      }
      const body = await response.text();
      if (!response.ok || body.length < MIN_BODY_CHARS) {
        return { ok: false, body: '', status, error: `not a result page (${status}, ${body.length} chars)` };
      }
      refusalsInARow = 0;
      return { ok: true, body, status };
    } catch (error) {
      return { ok: false, body: '', error: String(error instanceof Error ? error.message : error).slice(0, 80) };
    }
  }

  return {
    fetch(url: string): Promise<DirectSerpResult> {
      const turn = queue.then(async () => {
        const result = await open(url);
        if (!result.quotaBlocked) await wait(gapMs);
        return result;
      });
      queue = turn.catch(() => undefined);
      return turn;
    },
    stats: () => ({ pages, refusals }),
  };
}
