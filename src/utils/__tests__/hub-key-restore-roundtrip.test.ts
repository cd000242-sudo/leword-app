import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IDS, openSettingsScreen } from './fixtures/settings-screen-harness';

/**
 * "저장한 NAVER API HUB 키가 사라진다" 회귀.
 *
 * 뿌리: check-api-keys 가 허브 키 ID · 키 · 다른 계정 키 목록을 돌려주지 않아, 화면을 열 때마다 그 칸이
 * 비고 [저장]이 빈 값을 보내 저장된 키를 지웠다. 여기서는 진짜 IPC 처리기(check-api-keys ·
 * save-keyword-settings · probe-naver-api-hub)와 ui/keyword-master.html 의 진짜 불러오기·저장 코드를
 * 가짜 DOM 위에서 실행해 "불러오기 → 저장" 한 바퀴를 돌린다. 키 값은 전부 가짜이고 네트워크는 쓰지 않는다.
 */
const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  config: {} as Record<string, any>,
  probe: vi.fn(),
}));
vi.mock('electron', () => ({
  ipcMain: { listenerCount: () => 0, handle: (name: string, fn: any) => mocks.handlers.set(name, fn) },
  app: { getPath: () => 'C:/leword-test-user', isPackaged: false, getAppPath: () => 'C:/leword-test-app' },
}));
vi.mock('../environment-manager', () => ({
  EnvironmentManager: {
    getInstance: () => ({
      getConfig: () => ({ ...mocks.config }),
      saveConfig: async (patch: Record<string, any>) => { mocks.config = { ...mocks.config, ...patch }; },
      reloadConfig: () => undefined,
    }),
  },
}));
vi.mock('../naver-api-hub', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  probeApiHub: mocks.probe,
  resetApiHubSessionState: () => undefined,
}));
import { setupConfigUtilityHandlers } from '../../main/handlers/config-utility';

const SAVED = {
  naverClientId: 'test-naver-id',
  naverClientSecret: 'test-naver-secret',
  naverApiHubKeyId: 'TEST-HUB-ID-1',
  naverApiHubKey: 'test-hub-key-1',
  naverApiHubBase: 'https://hub.example.invalid',
  naverApiHubKeyPool: [
    { keyId: 'TEST-POOL-ID-2', key: 'test-pool-key-2' },
    { keyId: 'TEST-POOL-ID-3', key: 'test-pool-key-3' },
  ],
};

const route = (overrides: Record<string, (payload?: any) => any> = {}) => async (channel: string, payload?: any) => {
  if (overrides[channel]) return overrides[channel](payload);
  if (channel === 'get-naver-api-hub-pool-status') return { ok: true, states: [] };
  const handler = mocks.handlers.get(channel);
  if (!handler) throw new Error(`unrouted channel ${channel}`);
  return handler({}, payload);
};
const withoutHubFields = async (payload?: any) => {
  const { naverApiHubKeyId, naverApiHubKey, naverApiHubKeyPool, ...rest } = await mocks.handlers.get('check-api-keys')!({}, payload);
  return rest;
};
const storedHub = () => ({
  id: mocks.config.naverApiHubKeyId,
  key: mocks.config.naverApiHubKey,
  pool: mocks.config.naverApiHubKeyPool,
});

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined); // the handlers log every registration
  mocks.handlers.clear();
  mocks.config = JSON.parse(JSON.stringify(SAVED));
  mocks.probe.mockReset();
  setupConfigUtilityHandlers();
});

describe('check-api-keys 응답', () => {
  it('저장된 허브 키 ID · 키 · 다른 계정 키 목록을 돌려준다', async () => {
    const response = await mocks.handlers.get('check-api-keys')!({});
    expect(response.naverApiHubKeyId).toBe(SAVED.naverApiHubKeyId);
    expect(response.naverApiHubKey).toBe(SAVED.naverApiHubKey);
    expect(response.naverApiHubKeyPool).toEqual(SAVED.naverApiHubKeyPool);
  });

  it('저장된 것이 없으면 빈 문자열과 빈 목록이다(필드는 항상 있다)', async () => {
    mocks.config = {};
    const response = await mocks.handlers.get('check-api-keys')!({});
    expect(response).toMatchObject({ naverApiHubKeyId: '', naverApiHubKey: '', naverApiHubKeyPool: [] });
  });

  it('목록은 빈 줄 · 가려진 표시값 · 중복을 걸러서 준다', async () => {
    mocks.config.naverApiHubKeyPool = [
      { keyId: 'TEST-POOL-ID-2', key: 'test-pool-key-2' },
      { keyId: 'TEST-POOL-ID-2', key: 'test-pool-key-2' },
      { keyId: 'TEST-POOL-ID-9', key: '••••••••' },
      { keyId: '', key: '' },
    ];
    const response = await mocks.handlers.get('check-api-keys')!({});
    expect(response.naverApiHubKeyPool).toEqual([{ keyId: 'TEST-POOL-ID-2', key: 'test-pool-key-2' }]);
  });
});

describe('불러오기 → 저장 한 바퀴 (진짜 화면 코드 + 진짜 처리기)', () => {
  it('아무것도 안 고치고 저장해도 허브 키와 다른 계정 키가 그대로 남는다', async () => {
    const screen = openSettingsScreen(route());
    await screen.load();
    expect(screen.input(IDS.hubKeyId).value).toBe(SAVED.naverApiHubKeyId);
    expect(screen.input(IDS.hubKey).value).toBe(SAVED.naverApiHubKey);
    expect(screen.poolRows()).toHaveLength(2);

    await screen.save();
    expect(storedHub()).toEqual({ id: SAVED.naverApiHubKeyId, key: SAVED.naverApiHubKey, pool: SAVED.naverApiHubKeyPool });
  });

  it('저장 직후 다시 불러와도 값이 칸에 남아 있다', async () => {
    const screen = openSettingsScreen(route());
    await screen.load();
    await screen.save();
    await screen.flushTimers();
    expect(screen.input(IDS.hubKey).value).toBe(SAVED.naverApiHubKey);
    expect(screen.poolRows()).toHaveLength(2);
  });

  it('불러오기가 실패해도(IPC 오류) 저장이 허브 키를 지우지 않는다', async () => {
    const screen = openSettingsScreen(route({ 'check-api-keys': () => { throw new Error('ipc down'); } }));
    await screen.load();
    await screen.save();
    expect(storedHub()).toEqual({ id: SAVED.naverApiHubKeyId, key: SAVED.naverApiHubKey, pool: SAVED.naverApiHubKeyPool });
  });

  it('응답에 허브 칸이 없으면(옛 앱·오류 응답) 저장이 허브 키와 목록을 지우지 않는다', async () => {
    const screen = openSettingsScreen(route({ 'check-api-keys': withoutHubFields }));
    await screen.load();
    await screen.save();
    expect(storedHub()).toEqual({ id: SAVED.naverApiHubKeyId, key: SAVED.naverApiHubKey, pool: SAVED.naverApiHubKeyPool });
  });

  it('불러오기 실패 뒤 연결 확인(다른 계정 줄)도 저장된 목록을 새 줄 하나로 덮지 않는다', async () => {
    mocks.probe.mockResolvedValue({ ok: true, detail: 'ok' });
    const screen = openSettingsScreen(route({ 'check-api-keys': withoutHubFields }));
    await screen.load();
    screen.win.addNaverApiHubPoolRow({ keyId: 'TEST-NEW-ID', key: 'test-new-key' }, '확인 필요');
    await screen.win.probeNaverApiHubPoolRow(screen.poolRows()[0]);
    expect(mocks.probe).toHaveBeenCalledTimes(1);
    expect(mocks.config.naverApiHubKeyPool).toEqual(SAVED.naverApiHubKeyPool);
  });

  it('사용자가 일부러 비우면(허브 키 칸 · 다른 계정 줄 지우기) 그때만 지워진다', async () => {
    const screen = openSettingsScreen(route());
    await screen.load();
    for (const id of [IDS.hubKeyId, IDS.hubKey]) {
      screen.lockButton(screen.input(id))!.click(); // [보기]
      screen.input(id).value = '';
    }
    const [first] = screen.poolRows();
    first.children.find((child) => child.textContent === '지우기')!.click();

    await screen.save();
    expect(storedHub()).toEqual({ id: '', key: '', pool: [SAVED.naverApiHubKeyPool[1]] });
  });

  it('저장된 것이 없고 불러오기도 실패했을 때 새로 입력한 한 쌍은 저장된다', async () => {
    mocks.config = {};
    const screen = openSettingsScreen(route({ 'check-api-keys': () => { throw new Error('ipc down'); } }));
    await screen.load();
    screen.input(IDS.hubKeyId).value = 'TEST-TYPED-ID';
    screen.input(IDS.hubKey).value = 'test-typed-key';
    await screen.save();
    expect(mocks.config.naverApiHubKeyId).toBe('TEST-TYPED-ID');
    expect(mocks.config.naverApiHubKey).toBe('test-typed-key');
  });
});
