import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ recover: vi.fn(), exec: vi.fn(), ledger: '{}' }));
vi.mock('electron', () => ({ app: { getPath: () => 'fixture-user-data' }, ipcMain: {} }));
vi.mock('fs', () => ({
  readFileSync: () => mocks.ledger,
  writeFileSync: (_: string, next: string) => { mocks.ledger = next; },
}));
vi.mock('child_process', () => ({ execFile: mocks.exec }));
vi.mock('../../main/topic-brief-recovery-host', () => ({ recoverPublicBriefs: mocks.recover }));
import { BOARDS, checkOnce, startCiWatchdog, stopCiWatchdog } from '../../main/handlers/ci-watchdog';

const now = Date.parse('2027-01-01T18:06:00+09:00');
const old = '2026-12-30T01:00:00Z';
const current = new Date(now).toISOString();
const fetchBoard = vi.fn(async (url: string, _options: RequestInit) => ({
  ok: true,
  json: async () => ({
    builtAt: old,
    rounds: [{ briefs: [{}], builtAt: old }],
    publishedAt: url.includes('preemption-board') ? current : old,
  }),
}));
beforeEach(() => {
  mocks.ledger = '{}';
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchBoard);
  mocks.recover.mockResolvedValue({ handled: true, ok: true, detail: 'done' });
  mocks.exec.mockImplementation((_cmd, _args, _opts, cb) => cb(null, '', ''));
});
afterEach(() => {
  stopCiWatchdog();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('scheduled board recovery', () => {
  it('dispatches missing picks during slow local generation without overlapping recovery or losing ledger keys', async () => {
    let release!: () => void;
    mocks.recover.mockImplementation(() => new Promise(resolve => {
      release = () => resolve({ handled: true, ok: true, detail: 'done' });
    }));
    const first = checkOnce(now);
    await vi.waitFor(() => expect(mocks.recover).toHaveBeenCalledOnce());
    try {
      await vi.waitFor(() => expect(mocks.exec).toHaveBeenCalledTimes(2), { timeout: 800 });
      const second = await checkOnce(now + 1_200_000);
      expect(second.acted).toBe(false);
      expect(mocks.recover).toHaveBeenCalledOnce();
      expect(mocks.exec).toHaveBeenCalledTimes(2);
      expect(Object.keys(JSON.parse(mocks.ledger)).sort()).toEqual([
        'issue-niche-board.yml-2027-01-01-저녁', 'today-picks.yml-2027-01-01-오후',
      ]);
    } finally { release(); }
    const result = await first;
    expect(result.acted).toBe(true);
    expect(result.reasons).toHaveLength(BOARDS.length);
    expect(result.reasons[0]).toBe('done');
  });

  it('limits board requests and avoids dispatching an unreadable board', async () => {
    fetchBoard.mockImplementationOnce(async () => { throw new Error('timeout'); });
    await checkOnce(now);
    expect(fetchBoard.mock.calls.every(([, opts]) => opts.signal instanceof AbortSignal)).toBe(true);
    expect(mocks.recover).not.toHaveBeenCalled();
  });

  it('does not run a delayed first tick after stop', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    startCiWatchdog();
    stopCiWatchdog();
    await vi.advanceTimersByTimeAsync(61_000);
    expect(fetchBoard).not.toHaveBeenCalled();
    expect(mocks.exec).not.toHaveBeenCalled();
  });

  it('skips operator downloads on a member PC, then recovers on the next authenticated tick', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    let owner = false;
    mocks.exec.mockImplementation((_cmd, args, _opts, cb) => {
      const result = args[0] === 'api' ? (owner ? 'cd000242-sudo' : 'ordinary-member') : '';
      cb(null, result, '');
    });
    startCiWatchdog();
    await vi.advanceTimersByTimeAsync(61_000);
    expect(fetchBoard).not.toHaveBeenCalled();
    expect(mocks.recover).not.toHaveBeenCalled();
    owner = true;
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(fetchBoard).toHaveBeenCalledTimes(BOARDS.length);
    expect(mocks.exec.mock.calls.filter(([,args]) => args[0] === 'workflow')).toHaveLength(2);
  });
});
