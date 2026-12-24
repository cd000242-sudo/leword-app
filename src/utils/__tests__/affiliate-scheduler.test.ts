import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** The timer must never open an affiliate platform by itself; it only keeps the operator's Coupang board fresh. */
const probe = vi.hoisted(() => ({ enabled: true, spawn: vi.fn(), refresh: vi.fn(async () => ({ status: 'published', reason: 'published' })) }));
vi.mock('electron', () => ({ app: { getPath: () => 'C:/affiliate-scheduler-test', getAppPath: () => 'C:/app' }, ipcMain: {}, Notification: { isSupported: () => false }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock('child_process', () => ({ spawn: probe.spawn }));
vi.mock('../../main/topic-brief-preferences', () => ({ readBriefProvider: () => 'codex' }));
vi.mock('../../main/affiliate-publisher', () => ({ isAffiliatePublishingEnabled: () => probe.enabled, publishAffiliateSnapshot: vi.fn() }));
vi.mock('../../main/coupang-affiliate-board', () => ({ refreshOperatorCoupangBoard: probe.refresh }));
import { startCoupangBoardScheduler, stopCoupangBoardScheduler } from '../../main/handlers/affiliate-local';

beforeEach(() => { vi.useFakeTimers(); probe.enabled = true; probe.spawn.mockClear(); probe.refresh.mockClear(); });
afterEach(() => { stopCoupangBoardScheduler(); vi.useRealTimers(); });

it('이틀을 켜 두어도 제휴 플랫폼을 저절로 열지 않고 쿠팡 판만 새로 받는다', async () => {
  startCoupangBoardScheduler();
  await vi.advanceTimersByTimeAsync(48 * 60 * 60 * 1000);
  expect(probe.spawn).not.toHaveBeenCalled();
  expect(probe.refresh).toHaveBeenCalledWith('C:/affiliate-scheduler-test');
});

it('운영자 PC 가 아니면 아무것도 하지 않는다', async () => {
  probe.enabled = false;
  startCoupangBoardScheduler();
  await vi.advanceTimersByTimeAsync(48 * 60 * 60 * 1000);
  expect(probe.spawn).not.toHaveBeenCalled();
  expect(probe.refresh).not.toHaveBeenCalled();
});
