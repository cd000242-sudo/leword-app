import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ dir: '', secure: true, user: 'owner', valid: true, expired: false }));
vi.mock('electron', () => ({
  app: { getPath: () => state.dir, isPackaged: true },
  safeStorage: {
    isEncryptionAvailable: () => state.secure, getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (v: string) => Buffer.from(Buffer.from(v).map(n => n ^ 170)),
    decryptString: (v: Buffer) => Buffer.from(v.map(n => n ^ 170)).toString(),
  },
  dialog: { showMessageBox: vi.fn() },
}));
vi.mock('../../utils/licenseManager', () => ({
  loadLicense: async () => ({ userId: state.user, isValid: state.valid }), isLicenseExpired: () => state.expired,
}));
vi.mock('../../main/handlers/affiliate-local', () => ({
  openOperatorPlatform: vi.fn(), operatorCollectorState: () => ({ running: false, spaceId: '', lastRunAt: null }),
}));
import { createAffiliateOperatorDeps } from '../../main/affiliate-operator-host';
import { readOperatorCoupangKeys, saveOperatorCoupangKeys } from '../../main/affiliate-operator-keys';

beforeEach(() => {
  Object.assign(state, { dir: fs.mkdtempSync(path.join(os.tmpdir(), 'affiliate-operator-')), secure: true, user: 'owner', valid: true, expired: false });
  fs.mkdirSync(path.join(state.dir, 'affiliate-local'));
});
afterEach(() => fs.rmSync(state.dir, { recursive: true, force: true }));

it('운영 PC에 지정한 아이디와 유효한 앱 로그인 계정이 일치하는 경우만 허용한다', async () => {
  const deps = createAffiliateOperatorDeps();
  const file = path.join(state.dir, 'affiliate-local', 'publish.json');
  expect(await deps.status('owner')).toBeNull();
  fs.writeFileSync(file, JSON.stringify({ enabled: true }));
  expect(await deps.status('owner')).toBeNull();
  fs.writeFileSync(file, JSON.stringify({ enabled: true, operatorUserId: 'owner' }));
  expect(await deps.status('owner')).toMatchObject({ operatorUserId: 'owner', coupangConfigured: false });
  expect(await deps.status('member')).toBeNull();
  state.user = 'member';
  expect(await deps.status('owner')).toBeNull();
  state.user = 'owner'; state.valid = false;
  expect(await deps.status('owner')).toBeNull();
  state.valid = true; state.expired = true;
  expect(await deps.status('owner')).toBeNull();
});

it('운영자 키는 OS 암호화 저장소만 사용하고 암호화 실패 시 기존 키를 보존한다', () => {
  const keys = { accessKey: 'test-access', secretKey: 'test-secret' };
  saveOperatorCoupangKeys(state.dir, keys);
  expect(readOperatorCoupangKeys(state.dir)).toEqual(keys);
  const file = path.join(state.dir, 'affiliate-local', 'coupang-operator.enc');
  expect(fs.readFileSync(file).includes(Buffer.from(keys.secretKey))).toBe(false);
  state.secure = false;
  expect(() => saveOperatorCoupangKeys(state.dir, { ...keys, secretKey: 'replacement' })).toThrow();
  expect(readOperatorCoupangKeys(state.dir)).toEqual(keys);
});
