/**
 * Runs the settings screen's REAL code in a fake DOM: the `<script src>` files ui/keyword-master.html
 * loads (in order, as the browser would), then loadKeywordSettings / the NAVER API HUB pool helpers /
 * saveKeywordSettings copied verbatim out of the HTML. IPC calls go to whatever `invoke` the test gives.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { FakeDocument, FakeElement } from './fake-settings-dom';

const UI_DIR = path.join(__dirname, '..', '..', '..', '..', 'ui');
export const HTML = fs.readFileSync(path.join(UI_DIR, 'keyword-master.html'), 'utf8');

export const IDS = {
  naverId: 'keywordNaverClientId',
  naverSecret: 'keywordNaverClientSecret',
  hubKeyId: 'keywordNaverApiHubKeyId',
  hubKey: 'keywordNaverApiHubKey',
  youtube: 'keywordYoutubeApiKey',
  adLicense: 'keywordNaverSearchAdAccessLicense',
  adSecret: 'keywordNaverSearchAdSecretKey',
  adCustomer: 'keywordNaverSearchAdCustomerId',
} as const;
const TEXT_IDS: string[] = [IDS.naverId, IDS.hubKeyId, IDS.youtube, IDS.adLicense, IDS.adCustomer];

function between(start: string, end: string): string {
  const from = HTML.indexOf(start);
  const to = HTML.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error(`settings code markers moved: "${start}" .. "${end}"`);
  return HTML.slice(from, to);
}

/** Local `<script src="...">` files, in document order (the browser would fetch them the same way). */
export function localScriptSources(): string[] {
  return [...HTML.matchAll(/<script[^>]*\ssrc="([^":]+)"[^>]*>\s*<\/script>/g)].map((m) => m[1]);
}

export interface SettingsScreen {
  doc: FakeDocument;
  win: Record<string, any>;
  alerts: string[];
  input(id: string): FakeElement;
  /** The [보기]/[가리기] button the lock script put next to an input (null when none). */
  lockButton(input: FakeElement): FakeElement | null;
  poolRows(): FakeElement[];
  load(): Promise<void>;
  save(): Promise<void>;
  flushTimers(): Promise<void>;
}

export function openSettingsScreen(invoke: (channel: string, payload?: any) => Promise<any>): SettingsScreen {
  const doc = new FakeDocument();
  Object.values(IDS).forEach((id) => doc.addInput(id, TEXT_IDS.includes(id) ? 'text' : 'password'));
  doc.addContainer('naverApiHubPoolRows');

  const timers: Array<() => unknown> = [];
  const alerts: string[] = [];
  const quiet = { log: () => undefined, warn: () => undefined, error: () => undefined };
  const sandbox: Record<string, any> = {
    document: doc,
    console: quiet,
    alert: (message: string) => { alerts.push(message); },
    setTimeout: (fn: () => unknown) => timers.push(fn),
    clearTimeout: () => undefined,
    checkApiStatus: () => undefined,
    electronAPI: { invoke },
  };
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);

  for (const src of localScriptSources()) {
    const file = path.join(UI_DIR, src);
    if (fs.existsSync(file)) vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: src });
  }
  const code = [
    between('async function loadKeywordSettings() {', '// 🔒 Manus 키 표시/숨김 토글'),
    between('// NAVER API HUB 다른 계정 키 — 행마다', '// 네이버 검색광고 API 발급 페이지 열기'),
  ].join('\n');
  vm.runInContext(code, context, { filename: 'keyword-master.html#settings' });

  const input = (id: string): FakeElement => {
    const el = doc.getElementById(id);
    if (!el) throw new Error(`no input ${id}`);
    return el;
  };
  return {
    doc,
    win: sandbox,
    alerts,
    input,
    lockButton: (el) => (el.parentNode ? el.parentNode.children.find((c) => c.tagName === 'BUTTON') || null : null),
    poolRows: () => doc.querySelectorAll('#naverApiHubPoolRows .naverApiHubPoolRow'),
    load: () => vm.runInContext('loadKeywordSettings()', context),
    save: () => sandbox.saveKeywordSettings(),
    flushTimers: async () => { while (timers.length) await timers.shift()!(); },
  };
}
