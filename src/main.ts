// LEWORD 독립 앱 - 메인 프로세스
process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';

// EPIPE 에러 방지 (stdout/stderr 닫힌 후 write 시도 시)
process.stdout?.on?.('error', (err: any) => { if (err?.code === 'EPIPE') return; });
process.stderr?.on?.('error', (err: any) => { if (err?.code === 'EPIPE') return; });
// File API polyfill for Electron (undici 호환성)
if (typeof globalThis.File === 'undefined') {
  // Blob polyfill 먼저
  if (typeof globalThis.Blob === 'undefined') {
    (globalThis as any).Blob = class Blob {
      constructor(public parts: any[] = [], public options: any = {}) { }
      get size() { return 0; }
      get type() { return this.options.type || ''; }
      slice() { return new Blob(); }
      stream() { return null; }
      text() { return Promise.resolve(''); }
      arrayBuffer() { return Promise.resolve(new ArrayBuffer(0)); }
    };
  }

  // File polyfill
  (globalThis as any).File = class File extends (globalThis as any).Blob {
    private _name: string;
    constructor(parts: any[], name: string, options: any = {}) {
      super(parts, options);
      this._name = name;
    }
    get name() { return this._name; }
    get lastModified() { return Date.now(); }
  };
}

import { app, BrowserWindow, ipcMain, shell, dialog, Tray, Menu, nativeImage } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
// v2.43.52: HTTP/HTTPS keep-alive 글로벌 활성 (import side-effect)
import './utils/http-keepalive';
import {
  initAutoUpdaterEarly,
  registerUpdaterHandlers,
  setUpdaterLoginWindow,
  registerHideableWindow,
  waitForUpdateCheck,
  isUpdating,
  isUpdateDownloaded,
  installDownloadedUpdate,
} from './updater';
import { setupKeywordMasterHandlers, stopMyLaneSchedulers } from './main/keywordMasterIpcHandlers';
import { setupPremiumHandlers } from './main/premiumFeatures';
import * as licenseManager from './utils/licenseManager';
import { checkInternetConnection, startNetworkMonitoring } from './utils/network-checker';
import { findChromePath, isChromeAvailable } from './utils/chrome-finder';
// v2.43.67: 시작 splash — 업데이트 후 빈 화면 시간 차단 (사용자 반발 해소)
import { showSplash, updateSplashStage, closeSplash, hideSplash, showSplashAgain } from './splash';
// v2.43.75: 자체 진단 + crash guard — "맘대로 꺼지자나" 보고 대응
import { setupCrashGuard, attachWindowCrashGuard, checkPreviousCrash, runStartupHealthCheck, getCrashLogPath } from './crash-guard';
// v2.43.79: 팀9 비평 — autosave (작업 데이터 30초 atomic write)
import { startAutosave } from './autosave';
// v2.43.81: Self-heal — pending 업데이트 자동 install (사용자 "기존 자동업데이트로 최신파일")
import { checkAndApplyPendingUpdate, registerRunOncePendingUpdate } from './self-heal';

// 네트워크 모니터링 정리 함수
let stopNetworkMonitoring: (() => void) | null = null;

// userData 경로 설정 (admin-panel과 동일한 경로 사용)
function initAppPaths() {
  // admin-panel과 동일한 경로 사용 (라이선스 및 설정 공유)
  const fixed = path.join(app.getPath('appData'), 'blogger-admin-panel');
  app.setName('blogger-admin-panel');
  app.setPath('userData', fixed);
  try {
    fs.mkdirSync(fixed, { recursive: true });
    // license 디렉토리도 생성
    const licenseDir = path.join(fixed, 'license');
    fs.mkdirSync(licenseDir, { recursive: true });
  } catch { }
  console.log('[LEWORD] userData =', app.getPath('userData'));
  console.log('[LEWORD] License path =', path.join(app.getPath('userData'), 'license', 'license.json'));
}

let keywordWindow: BrowserWindow | null = null;
let startupAuthWindow: BrowserWindow | null = null;
let transitioningFromAuth = false;

function trackStartupAuthWindow(win: BrowserWindow): void {
  startupAuthWindow = win;
  setUpdaterLoginWindow(win);
  win.once('closed', () => { if (startupAuthWindow === win) startupAuthWindow = null; });
}

function createKeywordWindow() {
  if (keywordWindow) {
    keywordWindow.focus();
    return;
  }

  // dist/main.js 또는 dist/src/main.js 양쪽 실행 경로를 모두 지원
  let preloadPath = path.join(__dirname, '../preload.js');

  // preload.js가 없으면 다른 경로들을 시도
  if (!fs.existsSync(preloadPath)) {
    const alternatives = [
      path.join(__dirname, '../../preload.js'),
      path.join(__dirname, 'preload.js'),
      path.join(process.cwd(), 'dist/preload.js'),
      path.join(app.getAppPath(), 'dist/preload.js'),
    ];

    for (const altPath of alternatives) {
      if (fs.existsSync(altPath)) {
        preloadPath = altPath;
        console.log('[LEWORD] ✅ preload.js 발견:', preloadPath);
        break;
      }
    }
  }

  const htmlCandidates = [
    path.join(__dirname, '../ui/keyword-master.html'),
    path.join(__dirname, '../../ui/keyword-master.html'),
    path.join(process.cwd(), 'ui/keyword-master.html'),
    path.join(app.getAppPath(), 'ui/keyword-master.html'),
    path.join(app.getAppPath(), 'dist/ui/keyword-master.html'),
  ];
  const htmlPath = htmlCandidates.find(candidate => fs.existsSync(candidate))
    || path.join(__dirname, '../ui/keyword-master.html');

  console.log('[LEWORD] __dirname:', __dirname);
  console.log('[LEWORD] preloadPath:', preloadPath);
  console.log('[LEWORD] preload exists:', fs.existsSync(preloadPath));
  console.log('[LEWORD] htmlPath:', htmlPath);
  console.log('[LEWORD] html exists:', fs.existsSync(htmlPath));

  if (!fs.existsSync(preloadPath)) {
    console.error('[LEWORD] ❌ preload.js를 찾을 수 없습니다!');
    console.error('[LEWORD] 시도한 경로들:', [
      path.join(__dirname, '../preload.js'),
      path.join(__dirname, '../../preload.js'),
      path.join(__dirname, 'preload.js'),
      path.join(process.cwd(), 'dist/preload.js'),
      path.join(app.getAppPath(), 'dist/preload.js'),
    ]);
  }

  keywordWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    title: 'LEWORD - 키워드마스터',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: preloadPath,
      sandbox: false,
      webSecurity: true
    },
    backgroundColor: '#667eea',
    show: false,
    frame: true,
    autoHideMenuBar: true
  });

  // 🔥 업데이트 발견 시 메인창도 숨겨지도록 등록
  // (자동로그인 시 로그인창이 뜨지 않아 숨길 대상이 없던 버그 수정)
  registerHideableWindow(keywordWindow);

  // v2.43.75: 메인창 crash / unresponsive 가드
  attachWindowCrashGuard(keywordWindow);

  // v2.43.79: autosave 시작 (renderer 30초 tick)
  startAutosave(() => keywordWindow);

  // v2.43.81: 종료 시 pending 업데이트 있으면 RunOnce 등록 (안전망)
  app.on('before-quit', () => {
    try { registerRunOncePendingUpdate(); } catch {}
    // 내 판(자리 감시·오늘의 글감·실시간 틈새) 타이머를 멈춘다.
    // 성능 우선 모드와는 무관하게 도는 것들이라(사장님 2026-09-11 "내 판만 돌게") 여기서 정리한다.
    try { stopMyLaneSchedulers(); } catch {}
  });

  // console.log('[LEWORD] preload script:', keywordWindow.webContents.getWebPreferences().preload);

  if (fs.existsSync(htmlPath)) {
    keywordWindow.loadFile(htmlPath);
  } else {
    keywordWindow.loadURL('data:text/html,<h1>LEWORD</h1><p>keyword-master.html을 찾을 수 없습니다.</p>');
  }

  // UI 콘솔 로그를 main 프로세스로 전달 (디버그용 - 배포 시 비활성화)
  if (!app.isPackaged) {
    keywordWindow.webContents.on('console-message', (_event, level, message) => {
      const levelStr = ['VERBOSE', 'LOG', 'WARN', 'ERROR'][level] || 'INFO';
      if (process.stdout.writable) {
        process.stdout.write(`[UI-${levelStr}] ${message}\n`);
      }
    });
  }

  keywordWindow.once('ready-to-show', () => {
    // v2.43.84: 사용자 보고 "UI 안 뜨는데" — 메인창 무조건 표시
    //   이전 logic: update 발견 시 메인창 show() 스킵 → 사용자 빈 화면
    //   NSIS install 실패 환경에서 LEWORD가 영영 안 켜지는 케이스 차단
    //   새 logic: 메인창 즉시 show. update flow 는 백그라운드 + 다운로드 완료 시 dialog
    closeSplash();
    if (isUpdating()) {
      console.log('[LEWORD] update flow active; keep main window visible');
    }
    /*
     * 윈도우 시작 시 자동 실행(--hidden)으로 뜬 경우엔 창을 띄우지 않는다 —
     * 트레이에만 올라가 연동을 살려 둔다(사장님 지시 2026-08-20). 사용자가
     * 직접 실행했을 때는 예전처럼 무조건 보여 준다.
     */
    if (process.argv.includes('--hidden')) {
      console.log('[LEWORD] 자동 시작(--hidden) — 트레이 상주, 창은 띄우지 않음');
      flushPendingSecondInstance();
      return;
    }
    keywordWindow?.show();
    console.log('[LEWORD] 메인창 표시 완료 (update flow 는 백그라운드 진행)');
    flushPendingSecondInstance();
  });

  // v2.42.41: X 버튼 기본 동작 = 종료 (이전 v2.42.27 기본 트레이 최소화 → 좀비 프로세스 신고)
  //   사용자가 명시적으로 "창 닫기 시 트레이로 최소화" 메뉴 토글을 켰을 때만 트레이로 hide
  keywordWindow.on('close', (event) => {
    if ((app as any).isQuiting) return; // 트레이 메뉴 "종료" 또는 명시적 quit
    const minimizeToTray = getTrayMinimizePref();
    if (minimizeToTray) {
      event.preventDefault();
      keywordWindow?.hide();
      if (!(app as any).__trayBalloonShown && tray) {
        try {
          tray.displayBalloon({
            title: 'LEWORD',
            content: '앱이 시스템 트레이로 이동했습니다. 완전 종료는 트레이 아이콘 우클릭 → 종료.',
          });
          (app as any).__trayBalloonShown = true;
        } catch {}
      }
    } else {
      // 기본: X = 종료
      (app as any).isQuiting = true;
    }
  });

  keywordWindow.on('closed', () => {
    keywordWindow = null;
  });
}

// v2.42.41: 트레이 최소화 모드 영구 저장 (기본 false — X 누르면 종료)
function getTrayPrefFilePath(): string {
  return path.join(app.getPath('userData'), 'tray-prefs.json');
}
function getTrayMinimizePref(): boolean {
  try {
    const file = getTrayPrefFilePath();
    if (!fs.existsSync(file)) return false;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return raw?.minimizeToTray === true;
  } catch { return false; }
}
function setTrayMinimizePref(value: boolean): void {
  try {
    const dir = app.getPath('userData');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(getTrayPrefFilePath(), JSON.stringify({ minimizeToTray: !!value }), 'utf8');
  } catch (e: any) {
    console.warn('[TRAY-PREF] 저장 실패:', e?.message);
  }
}

// v2.42.27: 시스템 트레이 (창 닫기 시 결과 보존)
let tray: Tray | null = null;
function createTray(): void {
  if (tray) return;
  try {
    // v2.43.13: 트레이 아이콘 경로 후보 확장 — packaged app(asar / resourcesPath)·dev·dist 모두 커버
    const iconCandidates = [
      path.join(app.getAppPath(), 'assets', '256.ico'),
      path.join(__dirname, '..', 'assets', '256.ico'),
      path.join(__dirname, '..', '..', 'assets', '256.ico'),
      path.join(process.resourcesPath || '', 'app.asar', 'assets', '256.ico'),
      path.join(process.resourcesPath || '', 'app', 'assets', '256.ico'),
      path.join(process.resourcesPath || '', 'assets', '256.ico'),
      path.join(process.cwd(), 'assets', '256.ico'),
    ];
    let icon: Electron.NativeImage | null = null;
    let usedPath = '';
    for (const p of iconCandidates) {
      if (!p) continue;
      try {
        if (fs.existsSync(p)) {
          const img = nativeImage.createFromPath(p);
          if (!img.isEmpty()) {
            icon = img;
            usedPath = p;
            break;
          }
        }
      } catch { /* skip */ }
    }
    if (!icon || icon.isEmpty()) {
      console.warn('[TRAY] ⚠️ 아이콘 파일 못 찾음 — 시도 경로:', iconCandidates.join(' | '));
      icon = nativeImage.createEmpty();
    } else {
      // v2.43.13: Windows 트레이는 16x16 권장 — 256x256 .ico 가 너무 크면 흐릿하거나 안 보이는 경우 있음
      try {
        const resized = icon.resize({ width: 16, height: 16, quality: 'best' });
        if (!resized.isEmpty()) icon = resized;
      } catch { /* keep original */ }
      console.log('[TRAY] ✅ 아이콘 로드:', usedPath);
    }
    tray = new Tray(icon);
    tray.setToolTip('LEWORD - 키워드마스터');

    const rebuildMenu = () => {
      if (!tray) return;
      const minimizeToTray = getTrayMinimizePref();
      const menu = Menu.buildFromTemplate([
        {
          label: '🔍 LEWORD 열기',
          click: () => {
            if (keywordWindow && !keywordWindow.isDestroyed()) {
              if (keywordWindow.isMinimized()) keywordWindow.restore();
              keywordWindow.show();
              keywordWindow.focus();
            }
          },
        },
        { type: 'separator' },
        // v2.43.82: 수동 업데이트 — NSIS install 실패 환경 대응
        {
          label: '🔄 업데이트 확인 및 적용',
          click: async () => {
            try {
              const { triggerManualUpdate } = await import('./self-heal');
              const result = await triggerManualUpdate(app.getVersion());
              if (result.installing) {
                console.log('[TRAY] 수동 업데이트 install 시작');
              } else if (result.message) {
                const { dialog: dlg } = require('electron');
                dlg.showMessageBox({
                  type: 'info',
                  title: 'LEWORD 업데이트',
                  message: result.message,
                  buttons: ['확인'],
                });
              }
            } catch (e: any) {
              console.error('[TRAY] 수동 업데이트 실패:', e?.message);
            }
          },
        },
        { type: 'separator' },
        {
          label: '창 닫기 시 트레이로 최소화',
          type: 'checkbox',
          checked: minimizeToTray,
          click: (item) => {
            setTrayMinimizePref(item.checked);
            rebuildMenu();
          },
        },
        { type: 'separator' },
        {
          label: '❌ 종료',
          click: () => {
            (app as any).isQuiting = true;
            app.quit();
          },
        },
      ]);
      tray.setContextMenu(menu);
    };
    rebuildMenu();

    // 트레이 아이콘 클릭 → 창 복원
    tray.on('click', () => {
      if (keywordWindow && !keywordWindow.isDestroyed()) {
        if (keywordWindow.isMinimized()) keywordWindow.restore();
        if (keywordWindow.isVisible()) keywordWindow.focus();
        else keywordWindow.show();
      }
    });
    console.log('[TRAY] ✅ 시스템 트레이 아이콘 등록');
  } catch (err: any) {
    console.error('[TRAY] 생성 실패:', err?.message);
  }
}

// 라이선스 인증 함수
// 1개월 코드: 기본 기능 사용 가능
// 3개월 코드: 기본 기능 + 프리미엄 기능 사용 가능
// 기간 만료 시 앱 자동 종료
async function checkLicense(): Promise<boolean> {
  console.log('[LEWORD] 앱 시작 - 라이선스 인증 필수');

  // 개발 모드에서는 인증 없이 시작 (테스트용)
  if (!app.isPackaged) {
    console.log('[LEWORD] Development mode - 인증 건너뜀');
    return true;
  }

  // 저장된 라이선스 + 자동로그인 시도
  const license = await licenseManager.loadLicense();

  if (license && license.isValid) {
    if (licenseManager.isLicenseExpired(license)) {
      console.log('[LEWORD] ⚠️ 저장된 라이선스 만료됨 — 삭제 후 로그인창으로 진행');
      await licenseManager.clearLicense();
    } else {
      // 🔐 저장된 credential 있으면 자동로그인 진행 인증창 표시 (v2.48.0)
      //   사용자 요청: "자동로그인 체크해놓으면 인증창 그냥 지나치는데 인증창에서
      //              자동로그인 되는 걸 보여주고 메인창 진입하게 해주세요"
      const creds = await licenseManager.loadCredentials();
      if (creds?.userId) {
        console.log('[LEWORD] 저장된 credential — 자동로그인 진행창 표시');
        const auto = await showAutoLoginDialog(creds.userId, license);
        if (auto.success) {
          console.log('[LEWORD] ✅ 자동로그인 성공');
          return true;
        }
        console.log('[LEWORD] 자동로그인 실패 — 수동 로그인창으로:', auto.message);
      } else {
        // credential 없으면 기존 흐름 (silent autoLogin 시도)
        const auto = await licenseManager.autoLogin();
        if (auto.success && auto.license) {
          console.log('[LEWORD] ✅ 자동로그인 성공:', auto.license.licenseType || auto.license.plan);
          return true;
        }
        console.log('[LEWORD] 자동로그인 실패/없음 — 로그인창 진행:', auto.message);
      }
    }
  }

  // 라이선스 인증창 표시 (필수) — 창을 닫으면 바로 종료
  console.log('[LEWORD] 라이선스 인증창 표시');
  const authResult = await showLicenseInputDialog();

  if (!authResult) {
    console.log('[LEWORD] 라이선스 인증 취소됨 — 앱 종료');
    app.quit();
    return false;
  }

  // 인증 성공 (showLicenseInputDialog에서 이미 검증 및 환영 화면 표시 완료)
  console.log('[LEWORD] ✅ 라이선스 인증 성공:', authResult.plan);
  return true;
}

/**
 * v2.48.0: 자동로그인 진행 인증창
 *   사용자 요청: "자동로그인 체크해놓으면 인증창 그냥 지나치는데
 *   인증창에서 자동로그인 되는 걸 보여주고 메인창 진입하게 해주세요"
 *
 * 흐름:
 *   1. 인증창 표시 (저장된 계정 ID 미리 채움 + 진행바)
 *   2. autoLogin() 호출 (백그라운드)
 *   3. 성공: 라이선스 정보 (등급, 남은 일수) 짧게 표시 → 1.5초 후 자동 close
 *   4. 실패: 에러 메시지 표시 → 사용자가 닫으면 수동 로그인창으로
 */
async function showAutoLoginDialog(savedUserId: string, savedLicense: any): Promise<{ success: boolean; message?: string }> {
  return new Promise((resolve) => {
    const autoLoginWin = new BrowserWindow({
      width: 480,
      height: 380,
      resizable: false,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      center: true,
      skipTaskbar: false,
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false,
      },
    });

    trackStartupAuthWindow(autoLoginWin);

    // 저장된 라이선스에서 기본 정보 추출 (서버 응답 전 표시용)
    const planRaw = String(savedLicense?.plan || savedLicense?.licenseType || '').toUpperCase();
    const isUnlimited = ['EX', 'UNLIMITED', 'PERMANENT'].includes(planRaw);
    let daysLeftPreview = -1;
    if (savedLicense?.expiresAt) {
      daysLeftPreview = Math.ceil((new Date(savedLicense.expiresAt).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
    }

    const html = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><title>LEWORD 자동 로그인</title>
<style>
  *{margin:0;padding:0;box-sizing:border-box;}
  body{font-family:'Noto Sans KR',sans-serif;background:transparent;display:flex;justify-content:center;align-items:center;min-height:100vh;padding:20px;-webkit-app-region:drag;}
  .container{background:linear-gradient(145deg,#1a1a2e 0%,#16213e 50%,#0f0f23 100%);padding:36px 40px;border-radius:24px;min-width:420px;box-shadow:0 25px 80px rgba(0,0,0,0.6),0 0 0 1px rgba(255,255,255,0.1);position:relative;overflow:hidden;-webkit-app-region:no-drag;color:#fff;}
  .logo{font-size:32px;text-align:center;margin-bottom:8px;color:#fbbf24;font-weight:700;letter-spacing:0.5px;}
  .subtitle{text-align:center;font-size:13px;color:rgba(255,255,255,0.6);margin-bottom:24px;}
  .account-box{background:rgba(99,102,241,0.1);border:1px solid rgba(168,85,247,0.3);border-radius:12px;padding:14px 16px;margin-bottom:20px;}
  .label{font-size:11px;color:rgba(255,255,255,0.5);text-transform:uppercase;letter-spacing:1px;margin-bottom:4px;}
  .value{font-size:16px;font-weight:600;color:#a78bfa;font-family:'Consolas',monospace;}
  .status{text-align:center;font-size:14px;color:rgba(255,255,255,0.85);margin:18px 0 8px;min-height:24px;}
  .status .ok{color:#34d399;font-weight:600;}
  .status .err{color:#fca5a5;font-weight:600;}
  .progress{height:4px;background:rgba(255,255,255,0.08);border-radius:2px;overflow:hidden;margin-bottom:8px;}
  .progress-bar{height:100%;background:linear-gradient(90deg,#fbbf24,#f59e0b);width:0;transition:width 0.3s ease;}
  .progress-bar.indeterminate{width:30%;animation:slide 1.5s ease-in-out infinite;}
  @keyframes slide{0%{margin-left:-30%;}100%{margin-left:100%;}}
  .license-info{background:rgba(34,197,94,0.08);border:1px solid rgba(34,197,94,0.3);border-radius:10px;padding:12px;margin-top:14px;display:none;text-align:center;}
  .license-info.show{display:block;}
  .license-info .grade{font-size:18px;font-weight:700;color:#34d399;margin-bottom:4px;}
  .license-info .days{font-size:13px;color:rgba(255,255,255,0.75);}
  .retry-btn{display:none;width:100%;margin-top:14px;padding:10px;background:linear-gradient(135deg,#6366f1,#8b5cf6);color:#fff;border:none;border-radius:10px;font-size:13px;font-weight:600;cursor:pointer;}
  .retry-btn.show{display:block;}
</style></head>
<body>
  <div class="container">
    <div class="logo">💎 LEWORD</div>
    <div class="subtitle">자동 로그인 진행 중</div>
    <div class="account-box">
      <div class="label">계정 ID</div>
      <div class="value"></div>
    </div>
    <div class="progress"><div class="progress-bar indeterminate" id="bar"></div></div>
    <div class="status" id="status">⏳ 서버 인증 중...</div>
    <div class="license-info" id="licInfo">
      <div class="grade" id="licGrade"></div>
      <div class="days" id="licDays"></div>
    </div>
    <button class="retry-btn" id="retryBtn">수동 로그인으로 진행</button>
  </div>
<script>
  const { ipcRenderer } = require('electron');
  const elStatus = document.getElementById('status');
  const elBar = document.getElementById('bar');
  const elLicInfo = document.getElementById('licInfo');
  const elLicGrade = document.getElementById('licGrade');
  const elLicDays = document.getElementById('licDays');
  const elRetry = document.getElementById('retryBtn');
  ipcRenderer.once('auth:account', (_event, user) => { document.querySelector('.value').textContent = user; });

  function formatGrade(plan, isUnlimited) {
    if (isUnlimited) return '✨ 영구제 (LIFE)';
    const p = (plan || '').toUpperCase();
    if (p === '1YEAR' || p === '365DAY') return '📅 1년';
    if (p === '3MONTHS' || p === '90DAY') return '📅 3개월';
    if (p === '1MONTH' || p === '30DAY') return '📅 1개월';
    return '📅 ' + (plan || '기간제');
  }

  // 서버 인증 호출
  (async () => {
    try {
      const result = await ipcRenderer.invoke('auth:auto-login');
      if (result?.success && result?.license) {
        const lic = result.license;
        const planRaw = (lic.plan || lic.licenseType || '').toUpperCase();
        const isUnlimited = ['EX','UNLIMITED','PERMANENT'].includes(planRaw) || lic.isUnlimited;
        let daysLeft = -1;
        if (lic.expiresAt) {
          daysLeft = Math.ceil((new Date(lic.expiresAt).getTime() - Date.now()) / (1000*60*60*24));
        }
        elBar.className = 'progress-bar';
        elBar.style.width = '100%';
        elStatus.innerHTML = '<span class="ok">✅ 인증 성공</span>';
        elLicGrade.textContent = formatGrade(lic.plan || lic.licenseType, isUnlimited);
        elLicDays.textContent = isUnlimited
          ? '제한 없이 모든 기능을 이용할 수 있습니다'
          : (daysLeft > 0 ? '남은 일수: ' + daysLeft + '일' : (daysLeft === 0 ? '오늘 만료됩니다!' : '만료됨'));
        elLicInfo.className = 'license-info show';
      } else {
        elBar.className = 'progress-bar';
        elBar.style.width = '100%';
        elBar.style.background = 'linear-gradient(90deg,#ef4444,#dc2626)';
        elStatus.textContent = '❌ ' + (result?.message || '인증 실패');
        elRetry.className = 'retry-btn show';
        elRetry.onclick = () => ipcRenderer.send('auto-login:manual');
      }
    } catch (e) {
      elStatus.textContent = '❌ 통신 오류: ' + (e?.message || e);
      elRetry.className = 'retry-btn show';
      elRetry.onclick = () => ipcRenderer.send('auto-login:manual');
    }
  })();
</script>
</body></html>`;

    // ⚠️ 메인창 IPC 핸들러는 아직 등록 전 — 임시 핸들러 등록
    const { ipcMain } = require('electron');
    let settled = false;
    let verifying = false;
    const controller = new AbortController();
    const finish = (success: boolean, message?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      controller.abort();
      ipcMain.removeListener('auto-login:manual', manual);
      ipcMain.removeHandler('auth:auto-login');
      resolve({ success, message });
      if (!autoLoginWin.isDestroyed()) autoLoginWin.close();
    };
    const manual = (event: Electron.IpcMainEvent) => {
      if (event.sender === autoLoginWin.webContents) finish(false, '수동 로그인');
    };
    const watchdog = setTimeout(() => finish(false, '인증 시간 초과'), licenseManager.LICENSE_REQUEST_TIMEOUT_MS + 5000);
    ipcMain.on('auto-login:manual', manual);
    ipcMain.handle('auth:auto-login', async (event: Electron.IpcMainInvokeEvent) => {
      if (event.sender !== autoLoginWin.webContents || verifying) return { success: false };
      verifying = true;
      const result = await licenseManager.autoLogin(controller.signal);
      if (settled || !result.success || !result.license) return { success: false, message: result.message };
      const { plan, licenseType, isUnlimited, expiresAt } = result.license;
      clearTimeout(watchdog);
      setTimeout(() => finish(true), 1800);
      return { success: true, license: { plan, licenseType, isUnlimited, expiresAt } };
    });
    autoLoginWin.once('closed', () => finish(false, '자동 로그인 창 닫힘'));
    autoLoginWin.webContents.once('did-finish-load', () => autoLoginWin.webContents.send('auth:account', savedUserId));
    void autoLoginWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => finish(false, '인증 화면을 열지 못했습니다.'));
  });
}

async function showLicenseInputDialog(): Promise<{ success: boolean; plan?: string; message?: string } | null> {
  // 저장된 라이선스에서 아이디 가져오기 (미리 채우기용)
  const savedLicense = await licenseManager.loadLicense();
  const savedUserId = savedLicense?.userId || '';
  const hasRegistered = !!savedUserId; // 이미 등록된 사용자인지

  // 🔐 기억하기 체크박스 + 자동 채움용 저장된 credential
  const savedCreds = await licenseManager.loadCredentials();
  const savedUserPassword = savedCreds?.userPassword || '';
  const rememberByDefault = !!savedCreds;   // credential 저장돼있으면 기본 체크

  return new Promise((resolve) => {
    // TODO: Refactor license window to use a preload script instead of nodeIntegration: true
    const licenseWindow = new BrowserWindow({
      width: 580,
      height: 760,
      resizable: false,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      center: true,
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false,
      },
    });

    // 🔥 updater 모듈에 로그인창 참조 등록 — 업데이트 발견 시 hide() 호출용
    trackStartupAuthWindow(licenseWindow);

    const licenseHtml = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <title>LEWORD 라이선스 인증</title>
        <style>
          
          * {
            margin: 0;
            padding: 0;
            box-sizing: border-box;
          }
          
          body {
            font-family: 'Noto Sans KR', sans-serif;
            background: transparent;
            display: flex;
            justify-content: center;
            align-items: center;
            min-height: 100vh;
            padding: 20px;
            -webkit-app-region: drag;
          }
          
          .container {
            background: linear-gradient(145deg, #1a1a2e 0%, #16213e 50%, #0f0f23 100%);
            padding: 44px 48px;
            border-radius: 24px;
            min-width: 480px;
            box-shadow: 
              0 25px 80px rgba(0, 0, 0, 0.6),
              0 0 0 1px rgba(255, 255, 255, 0.1),
              inset 0 1px 0 rgba(255, 255, 255, 0.1);
            position: relative;
            overflow: hidden;
            -webkit-app-region: no-drag;
          }
          
          .container::before {
            content: '';
            position: absolute;
            top: -50%;
            left: -50%;
            width: 200%;
            height: 200%;
            background: conic-gradient(from 0deg, transparent, rgba(251, 191, 36, 0.03), transparent 30%);
            animation: rotate 20s linear infinite;
          }
          
          @keyframes rotate {
            100% { transform: rotate(360deg); }
          }
          
          .content {
            position: relative;
            z-index: 1;
          }
          
          .logo-section {
            text-align: center;
            margin-bottom: 32px;
          }
          
          .diamond-icon {
            font-size: 56px;
            display: inline-block;
            animation: sparkle 3s ease-in-out infinite;
            filter: drop-shadow(0 0 20px rgba(251, 191, 36, 0.5));
          }
          
          @keyframes sparkle {
            0%, 100% { transform: scale(1) rotate(0deg); filter: drop-shadow(0 0 20px rgba(251, 191, 36, 0.5)); }
            50% { transform: scale(1.05) rotate(5deg); filter: drop-shadow(0 0 30px rgba(251, 191, 36, 0.8)); }
          }
          
          .title {
            font-family: 'Playfair Display', serif;
            font-size: 32px;
            font-weight: 700;
            background: linear-gradient(135deg, #fbbf24 0%, #f59e0b 50%, #fcd34d 100%);
            -webkit-background-clip: text;
            -webkit-text-fill-color: transparent;
            margin-top: 12px;
            letter-spacing: 3px;
          }
          
          .subtitle {
            color: rgba(255, 255, 255, 0.6);
            font-size: 13px;
            margin-top: 8px;
            font-weight: 300;
            letter-spacing: 1px;
          }
          
          .divider {
            height: 1px;
            background: linear-gradient(90deg, transparent, rgba(251, 191, 36, 0.3), transparent);
            margin: 28px 0;
          }
          
          .input-group {
            margin-bottom: 20px;
          }
          
          label {
            display: block;
            color: rgba(255, 255, 255, 0.7);
            font-size: 12px;
            font-weight: 500;
            margin-bottom: 8px;
            text-transform: uppercase;
            letter-spacing: 1px;
          }
          
          input {
            width: 100%;
            padding: 16px 20px;
            font-size: 15px;
            font-family: 'Noto Sans KR', sans-serif;
            background: rgba(255, 255, 255, 0.05);
            border: 2px solid rgba(255, 255, 255, 0.1);
            border-radius: 12px;
            color: white;
            transition: all 0.3s ease;
          }
          
          input::placeholder {
            color: rgba(255, 255, 255, 0.3);
          }
          
          input:focus {
            outline: none;
            border-color: #fbbf24;
            background: rgba(251, 191, 36, 0.05);
            box-shadow: 0 0 0 4px rgba(251, 191, 36, 0.1);
          }
          
          .license-input {
            font-family: 'Courier New', monospace;
            letter-spacing: 2px;
            text-align: center;
            font-size: 16px;
          }
          
          .info-text {
            color: rgba(255, 255, 255, 0.4);
            font-size: 11px;
            margin-top: 8px;
            text-align: center;
          }
          
          .error-message {
            color: #f87171;
            font-size: 13px;
            margin-top: 12px;
            padding: 12px 16px;
            background: rgba(248, 113, 113, 0.1);
            border-radius: 8px;
            border-left: 3px solid #f87171;
            display: none;
          }
          
          .submit-btn {
            width: 100%;
            padding: 18px;
            font-size: 16px;
            font-weight: 600;
            font-family: 'Noto Sans KR', sans-serif;
            background: linear-gradient(135deg, #fbbf24 0%, #f59e0b 100%);
            color: #1a1a2e;
            border: none;
            border-radius: 12px;
            cursor: pointer;
            margin-top: 24px;
            transition: all 0.3s ease;
            position: relative;
            overflow: hidden;
            text-transform: uppercase;
            letter-spacing: 2px;
          }
          
          .submit-btn::before {
            content: '';
            position: absolute;
            top: 0;
            left: -100%;
            width: 100%;
            height: 100%;
            background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.3), transparent);
            transition: left 0.5s;
          }
          
          .submit-btn:hover {
            transform: translateY(-2px);
            box-shadow: 0 10px 30px rgba(251, 191, 36, 0.4);
          }
          
          .submit-btn:hover::before {
            left: 100%;
          }
          
          .submit-btn:active {
            transform: translateY(0);
          }
          
          .close-btn {
            position: absolute;
            top: 16px;
            right: 16px;
            width: 32px;
            height: 32px;
            background: rgba(255, 255, 255, 0.1);
            border: none;
            border-radius: 50%;
            color: rgba(255, 255, 255, 0.5);
            font-size: 18px;
            cursor: pointer;
            transition: all 0.3s ease;
            display: flex;
            align-items: center;
            justify-content: center;
            z-index: 10;
          }
          
          .close-btn:hover {
            background: rgba(239, 68, 68, 0.3);
            color: #f87171;
          }
          
          .footer-text {
            text-align: center;
            margin-top: 24px;
            color: rgba(255, 255, 255, 0.3);
            font-size: 11px;
          }
          
          .footer-text a {
            color: #fbbf24;
            text-decoration: none;
          }
          
          .footer-text a:hover {
            text-decoration: underline;
          }
        </style>
      </head>
      <body>
        <div class="container">
          <button class="close-btn" id="close-btn">✕</button>
          
          <div class="content">
            <div class="logo-section">
              <div class="diamond-icon">💎</div>
              <div class="title">LEWORD</div>
              <div class="subtitle">Premium Keyword Master</div>
            </div>
            
            <div class="divider"></div>
            
            <div class="input-group">
              <label>아이디</label>
              <input type="text" id="user-id" placeholder="아이디를 입력하세요" />
            </div>
            
            <div class="input-group">
              <label>비밀번호</label>
              <input type="password" id="user-password" placeholder="비밀번호를 입력하세요" />
            </div>

            <div class="input-group">
              <label>라이선스 코드</label>
              <input type="text" id="license-input" class="license-input" placeholder="라이선스 코드 입력 (prefix 포함 가능, 16-50자)" maxlength="50" />
              <div class="info-text">${hasRegistered ? '✅ 이미 등록된 사용자입니다. 비밀번호만 입력하세요!' : '최초 등록 시에만 코드가 필요합니다'}</div>
            </div>

            <label class="remember-row" style="display:flex; align-items:center; gap:10px; margin-top:6px; margin-bottom:14px; cursor:pointer; user-select:none; color:rgba(255,255,255,0.85); font-size:13px;">
              <input type="checkbox" id="remember-me" ${rememberByDefault ? 'checked' : ''} style="width:18px; height:18px; accent-color:#fbbf24; cursor:pointer;" />
              <span>아이디/비밀번호 기억하기 <span style="color:rgba(255,255,255,0.5); font-size:11px;">(다음 실행 시 자동 로그인)</span></span>
            </label>
            <div style="font-size:11px; color:rgba(255,255,255,0.4); margin-top:-8px; margin-bottom:14px; margin-left:28px;">
              🔒 OS 키체인 암호화로 저장됩니다 (Windows DPAPI / macOS Keychain)
            </div>

            <div id="error" class="error-message"></div>

            <button class="submit-btn" id="submit-btn">
              💎 인증하기
            </button>
            
            <div class="footer-text">
              라이선스 문의: <a href="https://open.kakao.com/o/sPcaslwh" id="kakao-link">카카오톡 오픈채팅</a>
            </div>
          </div>
        </div>
        
        <script>
          const userIdInput = document.getElementById('user-id');
          const userPasswordInput = document.getElementById('user-password');
          const licenseInput = document.getElementById('license-input');
          const submitBtn = document.getElementById('submit-btn');
          const closeBtn = document.getElementById('close-btn');
          const error = document.getElementById('error');
          const kakaoLink = document.getElementById('kakao-link');
          
          kakaoLink.addEventListener('click', (e) => {
            e.preventDefault();
            require('electron').shell.openExternal('https://open.kakao.com/o/sPcaslwh');
          });
          
          closeBtn.addEventListener('click', () => {
            const { ipcRenderer } = require('electron');
            ipcRenderer.send('license:close');
          });
          
          licenseInput.addEventListener('input', (e) => {
            // 대문자/영숫자/하이픈만 허용, 50자 제한
            // 실시간 하이픈 포맷팅은 제거 (16자 키만 가정하면 긴 prefix 키를 못 붙임)
            // submit 시 마지막 16자만 취해서 정규 형식으로 변환
            let value = e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '');
            if (value.length > 50) value = value.slice(0, 50);
            e.target.value = value;
          });
          
          const rememberCheckbox = document.getElementById('remember-me');
          require('electron').ipcRenderer.once('license:prefill', (_event, id, password) => {
            if (!userIdInput.value) userIdInput.value = id;
            if (!userPasswordInput.value) userPasswordInput.value = password;
          });

          submitBtn.addEventListener('click', () => {
            const userId = userIdInput.value.trim();
            const userPassword = userPasswordInput.value.trim();
            let code = licenseInput.value.trim();
            const rememberCredentials = !!rememberCheckbox?.checked;
            
            if (!userId && !userPassword && !code) {
              error.textContent = '아이디와 비밀번호를 입력해주세요.';
              error.style.display = 'block';
              return;
            }
            
            // 코드 정규화 — 공백 제거 + 대문자화 (prefix 포함 원본 그대로 서버로 전송)
            if (code) {
              code = code.toUpperCase().trim();
              if (code.length < 16 || code.length > 50) {
                error.textContent = '라이선스 코드는 16~50자 영문/숫자/하이픈입니다.';
                error.style.display = 'block';
                return;
              }
              if (!/^[A-Z0-9-]+$/.test(code)) {
                error.textContent = '라이선스 코드에 허용되지 않는 문자가 있습니다.';
                error.style.display = 'block';
                return;
              }
            }
            
            error.style.display = 'none';
            submitBtn.textContent = '인증 중...';
            submitBtn.disabled = true;
            
            try {
              console.log('[LICENSE-HTML] 인증 데이터 전송 시작');
              const { ipcRenderer } = require('electron');
              console.log('[LICENSE-HTML] ipcRenderer 로드 성공');
              
              // 인증 결과 수신 리스너 등록
              ipcRenderer.once('license:auth-result', (event, result) => {
                console.log('[LICENSE-HTML] 인증 결과 수신:', result);
                if (result.success) {
                  // 성공 시 환영 화면으로 전환
                  let planName = result.plan === 'unlimited' ? '무제한' : 
                                 result.plan === 'three-months-plus' ? '프리미엄' : '스탠다드';
                  
                  if (result.isUnlimited) {
                    planName = '영구제 ' + planName;
                  }

                  const planIcon = result.plan === 'unlimited' ? '💎' : 
                                   result.plan === 'three-months-plus' ? '👑' : '⭐';
                  
                  const planText = planIcon + ' ' + planName;
                  
                  document.querySelector('.container').innerHTML = 
                    '<div class="content" style="text-align: center;">' +
                      '<div style="font-size: 80px; margin-bottom: 20px; animation: sparkle 1s ease-in-out infinite;">✨</div>' +
                      '<div style="font-family: &#39;Playfair Display&#39;, serif; font-size: 36px; font-weight: 700; background: linear-gradient(135deg, #fbbf24 0%, #f59e0b 50%, #fcd34d 100%); -webkit-background-clip: text; -webkit-text-fill-color: transparent; margin-bottom: 16px;">환영합니다!</div>' +
                      '<div style="color: rgba(255, 255, 255, 0.8); font-size: 16px; margin-bottom: 32px; line-height: 1.8;">' +
                        '라이선스 인증이 완료되었습니다' +
                      '</div>' +
                      '<div style="background: rgba(251, 191, 36, 0.1); border: 1px solid rgba(251, 191, 36, 0.3); border-radius: 16px; padding: 20px; margin-bottom: 32px;">' +
                        '<div style="color: #fbbf24; font-size: 14px; margin-bottom: 8px;">라이선스 유형</div>' +
                        '<div style="color: white; font-size: 24px; font-weight: 700;">' + planText + '</div>' +
                      '</div>' +
                      '<div style="color: rgba(255, 255, 255, 0.5); font-size: 13px; margin-bottom: 24px;">' +
                        '키워드 마스터의 세계에 오신 것을 환영합니다!<br>' +
                        '최고의 키워드로 성공을 향해 함께 달려가요! 🚀' +
                      '</div>' +
                      '<div style="background: linear-gradient(135deg, #fbbf24 0%, #f59e0b 100%); color: #1a1a2e; padding: 16px 40px; border-radius: 12px; font-weight: 700; font-size: 16px; display: inline-block;">' +
                        '잠시 후 시작됩니다...' +
                      '</div>' +
                    '</div>';
                } else {
                  // 실패 시 오류 메시지 표시
                  error.textContent = result.message || '인증에 실패했습니다. 다시 시도해주세요.';
                  error.style.display = 'block';
                  submitBtn.textContent = '💎 인증하기';
                  submitBtn.disabled = false;
                }
              });
              
              ipcRenderer.send('license:auth', { userId, userPassword, licenseCode: code, rememberCredentials });
              console.log('[LICENSE-HTML] ipcRenderer.send 완료');
            } catch (err) {
              console.error('[LICENSE-HTML] 인증 전송 오류:', err);
              error.textContent = '인증 중 오류가 발생했습니다: ' + err.message;
              error.style.display = 'block';
              submitBtn.textContent = '💎 인증하기';
              submitBtn.disabled = false;
            }
          });
          
          [userIdInput, userPasswordInput, licenseInput].forEach(input => {
            input.addEventListener('keypress', (e) => {
              if (e.key === 'Enter') submitBtn.click();
            });
            input.addEventListener('focus', () => {
              error.style.display = 'none';
            });
          });
        </script>
      </body>
      </html>
    `;

    let resolved = false;
    let pending = false;
    let controller: AbortController | undefined;

    // 인증 요청 핸들러 - 서버에서 검증 후 결과를 창으로 전송
    const authHandler = async (event: Electron.IpcMainEvent, authData: any) => {
      if (event.sender !== licenseWindow.webContents || resolved || pending) return;
      pending = true;
      controller = new AbortController();
      const timeout = setTimeout(() => controller?.abort(), licenseManager.LICENSE_REQUEST_TIMEOUT_MS);
      console.log('[LICENSE-DIALOG] 인증 요청 수신:', authData ? '있음' : '없음');

      try {
        // 서버에서 인증 검증
        console.log('[LICENSE-DIALOG] 서버 인증 시작...');
        const { userId, userPassword, licenseCode, rememberCredentials } = authData;
        const result = await licenseManager.verifyAndSaveLicense({ userId, userPassword, licenseCode, rememberCredentials }, controller.signal);

        // 결과를 인증 창으로 전송
        if (!resolved && !licenseWindow.isDestroyed()) {
          licenseWindow.webContents.send('license:auth-result', result);
          if (result.success) {
            resolved = true;
            setTimeout(() => {
              resolve(result);
              if (!licenseWindow.isDestroyed()) licenseWindow.close();
            }, 2000);
          }
        }
      } catch (error: any) {
        console.error('[LICENSE-DIALOG] 인증 오류:', error);
        if (!licenseWindow.isDestroyed()) {
          licenseWindow.webContents.send('license:auth-result', {
            success: false,
            message: error.message || '서버 연결에 실패했습니다. 인터넷 연결을 확인해주세요.'
          });
        }
      } finally { clearTimeout(timeout); pending = false; }
    };

    // 닫기 버튼 핸들러
    const closeHandler = (event: Electron.IpcMainEvent) => {
      if (event.sender !== licenseWindow.webContents) return;
      console.log('[LICENSE-DIALOG] 닫기 버튼 클릭');
      if (!licenseWindow.isDestroyed()) {
        licenseWindow.close();
      }
    };

    ipcMain.on('license:auth', authHandler);
    ipcMain.on('license:close', closeHandler);

    licenseWindow.on('closed', () => {
      console.log('[LICENSE-DIALOG] 창 closed 이벤트, resolved:', resolved);
      ipcMain.removeListener('license:auth', authHandler);
      controller?.abort();
      ipcMain.removeListener('license:close', closeHandler);
      if (!resolved) {
        resolved = true;
        console.log('[LICENSE-DIALOG] 창이 먼저 닫힘 - null 반환');
        resolve(null);
      }
    });
    licenseWindow.webContents.once('did-finish-load', () => licenseWindow.webContents.send('license:prefill', savedUserId, savedUserPassword));
    void licenseWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(licenseHtml)}`).catch(() => {
      if (!licenseWindow.isDestroyed()) licenseWindow.close();
    });
  });
}

// v2.43.66: 업데이트 직후 leftover 프로세스가 lock 점유한 경우 — 즉시 quit 말고 1.5초 재시도
//   증상: 사용자가 업데이트 후 LEWORD 클릭해도 안 켜짐
//   원인: NSIS taskkill 직후 helper/자식 프로세스가 OS handle 정리 안 끝남 → lock 잔존
//   해결: 3회 × 500ms 재시도 (총 1.5초). 그래도 실패면 사용자 알림 후 quit
// v2.43.83: 사용자 보고 "하나만 켰는데 'LEWORD 이미 실행 중' dialog 뜸"
//   원인: v2.43.79에서 lock 재시도 logic 제거 → leftover process(NSIS 자식, Puppeteer chrome)가
//        정리되기 전에 lock 시도 → 실패 → dialog → quit
//   해결: Windows 의 ping 명령으로 sync sleep (busy-wait 없이) + 3회 재시도 (총 2초)
function acquireLockWithRetry(maxAttempts = 3, intervalMs = 700): boolean {
  for (let i = 0; i < maxAttempts; i++) {
    if (app.requestSingleInstanceLock()) return true;
    if (i < maxAttempts - 1) {
      try {
        // ping 으로 sync sleep — busy-wait 없이 OS event 처리 가능
        require('child_process').execSync(
          `ping -n ${Math.ceil(intervalMs / 1000) + 1} 127.0.0.1 > nul`,
          { stdio: 'ignore', timeout: intervalMs + 500 }
        );
      } catch {}
    }
  }
  return false;
}

// v2.43.79: pendingSecondInstance 큐잉 (팀3 비평)
//   부팅 0~3초 구간 second-instance 도착 시 keywordWindow null → 무반응
//   pending queue에 넣고 keywordWindow ready 후 flush
const pendingSecondInstance: Array<{ argv: string[]; cwd: string }> = [];
function flushPendingSecondInstance(): void {
  if (!keywordWindow || keywordWindow.isDestroyed()) return;
  if (pendingSecondInstance.length === 0) return;
  console.log(`[LEWORD] 보류된 second-instance ${pendingSecondInstance.length}건 flush`);
  pendingSecondInstance.length = 0;
  try {
    if (!keywordWindow.isVisible()) keywordWindow.show();
    if (keywordWindow.isMinimized()) keywordWindow.restore();
    keywordWindow.focus();
    keywordWindow.setAlwaysOnTop(true);
    keywordWindow.setAlwaysOnTop(false);
  } catch {}
}

// v2.43.75: crash guard 활성 — uncaughtException / unhandledRejection / child-process-gone 로깅
setupCrashGuard();

const isE2eSingleInstanceBypass = process.env.LEWORD_E2E_SKIP_SINGLE_INSTANCE === '1';
const gotSingleInstanceLock = isE2eSingleInstanceBypass ? true : acquireLockWithRetry();
if (!gotSingleInstanceLock) {
  // v2.43.83: dialog 제거 — silent quit
  //   기존 인스턴스의 second-instance 핸들러가 자동으로 메인창 focus + show
  //   dialog 띄우면 사용자 혼란 + 작업관리자 안내가 과도
  //   2초 재시도 후에도 실패면 진짜 다른 인스턴스 실행 중 (정상 케이스)
  console.log('[LEWORD] 단일 인스턴스 락 획득 실패 (2초 재시도 후) — silent quit, 기존 인스턴스 focus 전달');
  app.quit();
} else {
  app.on('second-instance', (_event, argv, cwd) => {
    console.log('[LEWORD] second-instance 이벤트');
    // v2.43.79: keywordWindow 없으면 큐잉
    if (!keywordWindow || keywordWindow.isDestroyed()) {
      if (startupAuthWindow && !startupAuthWindow.isDestroyed() && !isUpdating()) {
        if (startupAuthWindow.isMinimized()) startupAuthWindow.restore();
        startupAuthWindow.show();
        startupAuthWindow.focus();
      }
      console.log('[LEWORD] keywordWindow 미생성 — pendingSecondInstance 큐잉');
      pendingSecondInstance.push({ argv, cwd });
      return;
    }
    if (!keywordWindow.isVisible()) keywordWindow.show();
    if (keywordWindow.isMinimized()) keywordWindow.restore();
    keywordWindow.focus();
    try {
      keywordWindow.setAlwaysOnTop(true);
      keywordWindow.setAlwaysOnTop(false);
    } catch {}
  });
}

// 앱 초기화
/**
 * 윈도우 시작 시 자동 실행(사장님 지시 2026-08-20 "왜 자꾸 앱을 열라고 하니").
 *
 * 코덱스·제미나이·그록 구독은 로그인이 이 PC 안에서만 끝나므로 그 실행을
 * 앱이 대신한다 — 앱이 항상 떠 있으면 사용자는 앱을 '여는' 일이 없다.
 * `--hidden` 으로 시작하면 창 없이 트레이에만 올라간다. 끄고 싶으면
 * 윈도우 [설정 > 앱 > 시작 프로그램]에서 LEWORD 를 꺼면 된다.
 */
function ensureAutoLaunch(): void {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  try {
    const current = app.getLoginItemSettings({ args: ['--hidden'] });
    if (!current.openAtLogin) {
      app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] });
      console.log('[AUTOSTART] 윈도우 시작 시 자동 실행 등록 — 트레이 상주');
    }
  } catch (error: any) {
    console.warn('[AUTOSTART] 등록 실패(앱 동작에는 영향 없음):', error?.message);
  }
}

app.whenReady().then(async () => {
  // 락을 얻지 못한 경우 whenReady가 호출되더라도 추가 작업 안 함 (app.quit()이 이미 진행 중)
  if (!gotSingleInstanceLock) return;

  ensureAutoLaunch();

  // v2.43.67: 시작 splash 즉시 표시 — 사용자가 빈 화면 보는 시간 0
  //   업데이트 후 NSIS 진행창이 사라진 직후 곧바로 동일 디자인 splash 가 떠서
  //   "초반에 뜨고 사라졌다가 한참있다 앱이뜨니까" 빈 시간 차단
  // v2.43.70: 첫 메시지를 progressWindow 마지막 메시지와 자연 연결
  showSplash('✓ 설치 완료 — LEWORD 시작 중...');

  // v2.44.2: 이전 세션의 좀비 chrome.exe 정리 (LEWORD 번들 chromium만)
  // v2.46.0 F: 메인창 표시 차단하지 않도록 비차단(fire-and-forget) + timeout 2s로 단축
  //   기존: await 5초 → 콜드 스타트 5초 추가
  //   변경: 백그라운드 진행 → 메인창 표시 즉시
  (async () => {
    try {
      const { cleanupChromeZombies } = await import('./utils/chrome-zombie-cleaner');
      const killed = await cleanupChromeZombies(2000);
      if (killed > 0) {
        console.log(`[STARTUP] ✅ 이전 세션 좀비 chrome.exe ${killed}개 정리 완료`);
      }
    } catch (e: any) {
      console.warn('[STARTUP] 좀비 정리 실패 (무시):', e?.message);
    }
  })();

  // v2.43.75: 이전 세션 비정상 종료 확인 — 사용자에게 안내
  try {
    const crashCheck = checkPreviousCrash();
    if (crashCheck.hasIssue) {
      console.warn('[CRASH-GUARD] 이전 세션 비정상 종료:', crashCheck.summary);
      // 사용자 알림은 메인창 뜬 후 (방해 최소화) — IPC 로 UI에 전달 가능
      (app as any).__previousCrashSummary = crashCheck.summary;
    }
    const health = runStartupHealthCheck();
    if (!health.ok) {
      console.warn('[CRASH-GUARD] 환경 경고:', health.warnings);
    }
  } catch (e: any) {
    console.warn('[CRASH-GUARD] 진단 실패:', e?.message);
  }

  initAppPaths();

  // ========================================
  // 🌐 네트워크 및 Chrome 상태 확인
  // ========================================
  console.log('[LEWORD] 시스템 상태 확인 중...');
  await updateSplashStage('시스템 확인 중...');

  // 1. Chrome/Chromium 상태 확인
  const chromePath = findChromePath();
  if (chromePath) {
    console.log('[LEWORD] ✅ Chrome/Chromium 발견:', chromePath);
  } else {
    console.log('[LEWORD] ⚠️ Chrome이 없지만 Puppeteer 번들 Chromium으로 대체 시도');
  }

  // 2. 네트워크 연결 확인
  await updateSplashStage('인터넷 연결 확인 중...');
  const isOnline = await checkInternetConnection();
  if (isOnline) {
    console.log('[LEWORD] ✅ 인터넷 연결 확인됨');
  } else {
    console.log('[LEWORD] ⚠️ 인터넷 연결 없음 - 일부 기능이 제한될 수 있습니다');
    // 오프라인이어도 앱 실행은 허용 (캐시된 데이터 사용 가능)
  }

  // 3. 네트워크 모니터링 시작
  stopNetworkMonitoring = startNetworkMonitoring((online) => {
    console.log(`[LEWORD] 네트워크 상태 변경: ${online ? '온라인' : '오프라인'}`);
    // UI에 알림 전송 (필요시)
    if (keywordWindow && !keywordWindow.isDestroyed()) {
      keywordWindow.webContents.send('network-status-changed', online);
    }
  }, 60000); // 1분마다 체크

  // ========================================
  // 🔥 네이버 방식: 업데이트 체크와 인증창을 병렬로 실행
  // - 업데이트 체크는 fire-and-forget (블로킹 없음)
  // - 인증창을 즉시 표시 → UX 대기 시간 0
  // - 업데이트 발견 시 updater 모듈이 로그인창을 hide() 하고 진행 창 표시
  // ========================================
  await updateSplashStage('업데이트 확인 중...');

  // v2.43.81: self-heal — pending 업데이트 자동 install (electron-updater 보다 먼저)
  //   이전 quitAndInstall 실패로 pending/.exe 잔존 케이스 자동 복구
  try {
    const handled = await checkAndApplyPendingUpdate(app.getVersion());
    if (handled) {
      console.log('[LEWORD] self-heal: pending 업데이트 적용 중 — 현재 process 종료 예정');
      return; // app.exit(0) 이 self-heal 내부에서 실행됨
    }
  } catch (err: any) {
    console.warn('[LEWORD] self-heal 실패:', err?.message);
  }

  registerUpdaterHandlers();
  try {
    initAutoUpdaterEarly();
  } catch (err: any) {
    console.error('[LEWORD] initAutoUpdaterEarly 실패:', err?.message ?? err);
  }

  await updateSplashStage('라이선스 확인 중...');
  transitioningFromAuth = true;
  if (!(await checkLicense())) {
    transitioningFromAuth = false;
    if (isUpdating()) {
      console.log('[LEWORD] update flow active; continue normal license handling');
    }
    console.log('[LEWORD] 라이선스 인증 실패, 앱 종료');
    return;
  }

  // v2.43.75: crash guard IPC — UI 가 진단 정보 조회 가능
  ipcMain.handle('crash-guard:get-info', async () => {
    return {
      previousCrash: (app as any).__previousCrashSummary || null,
      logPath: getCrashLogPath(),
      health: runStartupHealthCheck(),
      version: app.getVersion(),
    };
  });
  ipcMain.handle('crash-guard:open-log', async () => {
    try { await shell.openPath(getCrashLogPath()); return { ok: true }; }
    catch (e: any) { return { ok: false, error: e?.message }; }
  });

  // 기본 IPC 핸들러 설정 (open-link, open-external)
  ipcMain.handle('open-link', async (_event, href: string) => {
    try {
      await shell.openExternal(href);
      return true;
    } catch (error) {
      console.error('[MAIN] open-link 오류:', error);
      return false;
    }
  });

  ipcMain.handle('open-external', async (_event, url: string) => {
    try {
      await shell.openExternal(url);
      return true;
    } catch (error) {
      console.error('[MAIN] open-external 오류:', error);
      return false;
    }
  });

  // IPC 핸들러 설정
  await updateSplashStage('환경 로드 중...');
  setupKeywordMasterHandlers();
  setupPremiumHandlers();

  // 키워드 마스터 창 열기
  await updateSplashStage('메인창 준비 중...');
  createKeywordWindow();
  transitioningFromAuth = false;

  // v2.42.27: 시스템 트레이 (창 닫기 시 결과 보존 — 사용자 요청)
  createTray();

  // v2.43.36 (Phase 3-A): 외부 trending → tracking-store cron 시작
  //   1팀 비평 해결: rich-feed-builder 거치지 않고 외부 30+ 소스에서 raw 키워드 자동 주입
  //   surge-detector autoScan 입력 풀이 동적으로 풍부해짐 (cold-start 해결)
  try {
    const { startExternalTrendingPump } = require('./utils/sources/external-trending-pump');
    startExternalTrendingPump();
  } catch (e: any) {
    console.warn('[LEWORD] external trending pump 시작 실패:', e?.message);
  }

  // v2.42.91: UI에서 트레이 토글 가능한 IPC 추가
  ipcMain.handle('tray-hide-to-tray', () => {
    if (keywordWindow && !keywordWindow.isDestroyed()) {
      keywordWindow.hide();
      try {
        if (!(app as any).__trayBalloonShown && tray) {
          tray.displayBalloon({
            title: 'LEWORD',
            content: '트레이로 이동했습니다. 우측 하단 트레이 아이콘 클릭 → 복원',
          });
          (app as any).__trayBalloonShown = true;
        }
      } catch {}
      return { success: true };
    }
    return { success: false };
  });
  ipcMain.handle('tray-get-pref', () => ({ success: true, minimizeToTray: getTrayMinimizePref() }));
  ipcMain.handle('tray-set-pref', (_e, p: { minimizeToTray: boolean }) => {
    setTrayMinimizePref(!!p?.minimizeToTray);
    return { success: true };
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createKeywordWindow();
    }
  });
});

// v2.43.0 → v2.44.2: 좀비 chrome.exe 방지 강화 + before-quit 동기화
//   v2.44.2 변경:
//     - 기존: async 핸들러인데 Electron이 동기 처리 기대 → graceful destroy 끝나기 전에
//       taskkill /F /T /PID self 호출 → 자식 chrome.exe 고아 프로세스화
//     - 신규: e.preventDefault()로 quit 보류 → graceful 완료 후 app.exit(0)
//     - taskkill self 제거. 대신 chrome-zombie-cleaner로 LEWORD chromium만 식별 정리
let gracefulQuitInProgress = false;
let gracefulQuitDone = false;
app.on('before-quit', (e) => {
  if (gracefulQuitDone) return;
  if (gracefulQuitInProgress) {
    e.preventDefault();
    return;
  }

  // v2.45.0 UPD7: quitAndInstall 흐름에서는 graceful cleanup 우회
  //   NSIS spawn 지연 방지. chrome 좀비만 동기로 빠르게 정리하고 즉시 exit.
  if ((app as any).__skipGracefulCleanup === true) {
    console.log('[QUIT] update install 흐름 — graceful cleanup 우회, 즉시 exit');
    gracefulQuitDone = true;
    try {
      const { cleanupChromeZombiesSync } = require('./utils/chrome-zombie-cleaner');
      cleanupChromeZombiesSync(1500);
    } catch {}
    // app.exit 직접 호출하지 않고 Electron의 quitAndInstall이 NSIS spawn 후 정상 quit하게 둠
    return;
  }

  // v2.49.62: pending 업데이트가 있으면 "정상 종료" 대신 GUI 설치로 라우팅.
  //   근본 버그 수정: 기존엔 autoInstallOnAppQuit 에 의존했으나 아래 graceful 경로가
  //   app.exit(0) 으로 끝나 electron-updater 의 'quit' 이벤트가 발화하지 않아 설치가
  //   영영 실행되지 않았다(updater.log 실측: 5세션 다운로드 중 install 시도 1회).
  //   이제 다운로드된 업데이트가 있으면 종료 시 installDownloadedUpdate() 로 명시 설치한다.
  //   단, "나중에" 후 정상 종료 설치는 앱을 다시 자동 실행하지 않는다.
  try {
    if (isUpdateDownloaded()) {
      console.log('[QUIT] pending 업데이트 감지 — GUI 설치로 라우팅');
      e.preventDefault();
      installDownloadedUpdate({ runAfterInstall: false }); // 내부 restartScheduled 가드로 중복 무해
      return;
    }
  } catch (err: any) {
    console.warn('[QUIT] 업데이트 설치 라우팅 실패, 정상 종료로 진행:', err?.message);
  }

  e.preventDefault();
  gracefulQuitInProgress = true;
  (app as any).isQuiting = true;

  (async () => {
    // 1) puppeteer 풀 graceful destroy (자기 자식 chrome.exe 정상 종료 시도)
    try {
      const { browserPool } = await import('./utils/puppeteer-pool');
      if (browserPool && typeof browserPool.destroy === 'function') {
        await Promise.race([
          browserPool.destroy(),
          new Promise(r => setTimeout(r, 3000)),
        ]);
      }
    } catch (e: any) { console.warn('[QUIT] browserPool.destroy:', e?.message); }

    // 2) api-cache cleanup interval 정리
    try {
      const { apiCache } = await import('./utils/api-cache');
      if (apiCache && typeof (apiCache as any).destroy === 'function') (apiCache as any).destroy();
    } catch {}

    // 3) LEWORD 번들 chromium chrome.exe 좀비 정리 (시스템 chrome은 건드리지 않음)
    try {
      const { cleanupChromeZombies } = await import('./utils/chrome-zombie-cleaner');
      await cleanupChromeZombies(3000);
    } catch (e: any) { console.warn('[QUIT] chrome zombie cleanup:', e?.message); }

    // 4) 트레이 정리
    try { tray?.destroy(); tray = null; } catch {}

    // 5) 정상 종료
    gracefulQuitDone = true;
    app.exit(0);
  })().catch(err => {
    console.warn('[QUIT] graceful quit 실패, 강제 종료:', err?.message);
    gracefulQuitDone = true;
    app.exit(1);
  });

  // 안전망: 10초 안에 안 끝나면 강제 종료
  setTimeout(() => {
    if (!gracefulQuitDone) {
      console.warn('[QUIT] graceful quit 타임아웃 — 강제 종료');
      gracefulQuitDone = true;
      app.exit(2);
    }
  }, 10000).unref?.();
});

app.on('window-all-closed', () => {
  // Authentication cancellation explicitly quits. A temporary gap between the two windows must not.
  if (transitioningFromAuth) return;
  // v2.42.27: 트레이로 hide만 한 상태에서는 'window-all-closed' 발생 안 함 (창은 살아있음)
  //   진짜 모두 destroy된 경우만 여기 도달
  if (stopNetworkMonitoring) {
    stopNetworkMonitoring();
    stopNetworkMonitoring = null;
  }
  // 트레이 정리
  try { tray?.destroy(); tray = null; } catch {}

  if (process.platform !== 'darwin') {
    app.quit();
  }
});
