import { EventEmitter } from 'events';
import * as fs from 'fs';
import { runInNewContext } from 'vm';
import * as ts from 'typescript';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Isolate the two real dialog implementations from main.ts, whose import starts the entire desktop application.
const source = ts.createSourceFile('main.ts', fs.readFileSync('src/main.ts', 'utf8'), ts.ScriptTarget.Latest, true);
const functions = source.statements.filter(node => ts.isFunctionDeclaration(node) && ['showAutoLoginDialog', 'showLicenseInputDialog'].includes(node.name?.text || ''));
const js = ts.transpile(functions.map(node => node.getText(source)).join('\n'), { target: ts.ScriptTarget.ES2020 });
const auth = { loadCredentials: vi.fn(), loadLicense: vi.fn(), autoLogin: vi.fn(), verifyAndSaveLicense: vi.fn(), LICENSE_REQUEST_TIMEOUT_MS: 20000 };
let win: TestWindow;
class TestWindow extends EventEmitter {
  destroyed = false;
  webContents = Object.assign(new EventEmitter(), { send: vi.fn() });
  loadURL = vi.fn(async () => { this.webContents.emit('did-finish-load'); });
  constructor() { super(); win = this; }
  isDestroyed() { return this.destroyed; }
  close() { this.destroyed = true; this.emit('closed'); }
}
const invoked = new Map<string, Function>();
const ipc = Object.assign(new EventEmitter(), { handle: (event: string, fn: Function) => invoked.set(event, fn), removeHandler: (event: string) => invoked.delete(event) });
function dialogs() {
  return runInNewContext(js + '\n;({showAutoLoginDialog,showLicenseInputDialog})', { BrowserWindow: TestWindow, trackStartupAuthWindow: () => {},
    licenseManager: auth, require: () => ({ ipcMain: ipc }), ipcMain: ipc, setTimeout, clearTimeout, AbortController, console: { log() {}, error() {} } });
}
beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); invoked.clear(); ipc.removeAllListeners(); });
afterEach(() => vi.useRealTimers());

it('서버에서 승인한 자동 로그인은 창 닫힘과 경합해도 성공으로 한 번만 종료한다', async () => {
  auth.autoLogin.mockResolvedValue({ success: true, license: { plan: 'p', isUnlimited: true, userPassword: 'fixture-secret' } });
  const completion = dialogs().showAutoLoginDialog('account', {});
  const response = await invoked.get('auth:auto-login')!({ sender: win.webContents });
  expect(response.success).toBe(true);
  expect(response.license).not.toHaveProperty('userPassword');
  await vi.advanceTimersByTimeAsync(1800);
  expect(await completion).toMatchObject({ success: true });
  expect(win.isDestroyed()).toBe(true);
  expect(invoked.size).toBe(0);
});

it('자동 인증이 응답하지 않으면 요청을 취소하고 수동 인증으로 이동한다', async () => {
  auth.autoLogin.mockImplementation((signal: AbortSignal) => new Promise(resolve => signal.addEventListener('abort', () => resolve({ success: false }))));
  const completion = dialogs().showAutoLoginDialog('account', {});
  const request = invoked.get('auth:auto-login')!({ sender: win.webContents });
  await vi.advanceTimersByTimeAsync(25000);
  expect(await completion).toMatchObject({ success: false });
  expect(await request).toMatchObject({ success: false });
});

it('수동 인증 시간초과 후 다시 시도할 수 있고 서버 승인으로만 다음 화면에 진입한다', async () => {
  auth.loadLicense.mockResolvedValue({ userId: 'account' });
  auth.loadCredentials.mockResolvedValue({ userPassword: 'fixture-secret' });
  const completion = dialogs().showLicenseInputDialog();
  await vi.advanceTimersByTimeAsync(1);
  expect(JSON.stringify(win.loadURL.mock.calls)).not.toContain('fixture-secret');
  const payload = { userId: 'account', userPassword: 'fixture-secret' };
  const event = { sender: win.webContents };
  ipc.emit('license:auth', { sender: {} }, payload);
  expect(auth.verifyAndSaveLicense).not.toHaveBeenCalled();
  auth.verifyAndSaveLicense.mockImplementationOnce((_data, signal: AbortSignal) => new Promise(resolve => signal.addEventListener('abort', () => resolve({ success: false, message: 'timeout' }))));
  ipc.emit('license:auth', event, payload);
  await vi.advanceTimersByTimeAsync(20000);
  expect(win.webContents.send).toHaveBeenCalledWith('license:auth-result', { success: false, message: 'timeout' });
  expect(win.isDestroyed()).toBe(false);
  auth.verifyAndSaveLicense.mockResolvedValue({ success: true, plan: 'standard' });
  ipc.emit('license:auth', event, payload);
  await vi.advanceTimersByTimeAsync(2000);
  expect(await completion).toEqual({ success: true, plan: 'standard' });
});
