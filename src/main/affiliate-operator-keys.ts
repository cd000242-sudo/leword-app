import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { safeStorage } from 'electron';

export interface OperatorCoupangKeys { accessKey: string; secretKey: string }
function storePath(userData: string): string { return path.join(userData, 'affiliate-local', 'coupang-operator.enc'); }

export function saveOperatorCoupangKeys(userData: string, keys: OperatorCoupangKeys): void {
  if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
    throw new Error('secure_storage_unavailable');
  }
  const target = storePath(userData);
  const tmp = target + '.' + randomUUID() + '.tmp';
  const encrypted = safeStorage.encryptString(JSON.stringify(keys));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    fs.writeFileSync(tmp, encrypted, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, target);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** Electron main process only. Browser callers receive a boolean. */
export function readOperatorCoupangKeys(userData: string): OperatorCoupangKeys | null {
  try {
    const key = JSON.parse(safeStorage.decryptString(fs.readFileSync(storePath(userData))));
    return typeof key.accessKey === 'string' && typeof key.secretKey === 'string' && key.accessKey && key.secretKey
      ? { accessKey: key.accessKey, secretKey: key.secretKey } : null;
  } catch { return null; }
}
