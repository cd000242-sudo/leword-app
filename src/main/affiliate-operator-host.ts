import { app, dialog } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { isLicenseExpired, loadLicense } from '../utils/licenseManager';
import { openOperatorPlatform, operatorCollectorState } from './handlers/affiliate-local';
import { readOperatorCoupangKeys, saveOperatorCoupangKeys } from './affiliate-operator-keys';
import type { AffiliateOperatorDeps } from './affiliate-operator-routes';

export function createAffiliateOperatorDeps(): AffiliateOperatorDeps {
  const userData = () => app.getPath('userData');
  let confirming = false;
  return {
    async status(user) {
      // The machine owner pins this ID locally. A website-supplied ID cannot enroll a machine.
      const file = path.join(userData(), 'affiliate-local', 'publish.json');
      let pin;
      try {
        if (!app.isPackaged || fs.statSync(file).size > 1024) return null;
        pin = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch { return null; }
      if (pin.enabled !== true || typeof pin.operatorUserId !== 'string' || !user || pin.operatorUserId !== user) return null;
      const license = await loadLicense();
      if (license?.isValid !== true || license.userId !== user || isLicenseExpired(license)) return null;
      return { operatorUserId: user, coupangConfigured: !!readOperatorCoupangKeys(userData()), ...operatorCollectorState() };
    },
    async confirm(user, command) {
      if (confirming) return false;
      confirming = true;
      try {
        const verb = 'platform' in command
          ? (command.platform === 'toss' ? '토스 수집 계정 로그인 창을 엽니다.' : '브랜드커넥트 수집 계정 로그인 창을 엽니다.')
          : '공용 쿠팡 상품 수집에 사용할 운영자 키를 이 PC에 저장합니다.';
        const answer = await dialog.showMessageBox({ type: 'question', title: 'LEWORD 제휴 수집 설정', message: verb,
          detail: `운영자 계정 · ${user}`, buttons: ['취소', '확인'], defaultId: 0, cancelId: 0, noLink: true });
        return answer.response === 1;
      } finally { confirming = false; }
    },
    async start(command) {
      if ('platform' in command) return openOperatorPlatform(command.platform, command.spaceId);
      const dir = userData();
      saveOperatorCoupangKeys(dir, command);
      void import('./coupang-affiliate-board').then(({ refreshOperatorCoupangBoard }) => refreshOperatorCoupangBoard(dir, { force: true }))
        .catch(() => console.warn('[제휴 운영자] 쿠팡 목록 갱신을 시작하지 못했습니다.'));
      return '이 PC에 운영자 키를 저장했습니다. 쿠팡 목록을 갱신합니다.';
    },
  };
}
