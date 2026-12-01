import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { FakeDocument, FakeElement } from './fixtures/fake-settings-dom';
import { HTML, IDS, localScriptSources, openSettingsScreen } from './fixtures/settings-screen-harness';

/**
 * 저장된 키 칸: 가려진 채(type=password) 잠기고(readOnly), [보기]를 누르면 보이면서 고칠 수 있다.
 * 값이 없는 칸은 지금처럼 바로 입력. 가림은 type 으로만 — value 에 "••••" 를 넣지 않는다.
 * 단위 시험은 ui/secret-field-lock.js 를 가짜 DOM 에서 실행하고, 화면 시험은 진짜 불러오기·저장·연결 확인
 * 코드를 그 위에서 실행한다(문자열 일치만으로 끝내지 않는다).
 */
const LOCK_FILE = path.join(__dirname, '..', '..', '..', 'ui', 'secret-field-lock.js');
const loadLock = (): any => {
  const mod = { exports: {} as any };
  new Function('module', fs.readFileSync(LOCK_FILE, 'utf8'))(mod);
  return mod.exports;
};
const textButton = (el: FakeElement) => el.parentNode!.children.find((c) => c.tagName === 'BUTTON')!;

describe('secret-field-lock 단위', () => {
  it('값이 있으면 가려지고 잠기며 [보기] 단추가 보인다', () => {
    const lock = loadLock();
    const doc = new FakeDocument();
    const input = doc.addInput('k', 'text', 'real-value');
    lock.attach(input, { document: doc });
    const button = textButton(input);
    expect([input.type, input.readOnly, input.value]).toEqual(['password', true, 'real-value']);
    expect([button.textContent, button.style.display]).toEqual(['보기', '']);
  });

  it('값이 없으면 지금처럼 바로 입력할 수 있다(원래 type 유지, 단추 숨김)', () => {
    const lock = loadLock();
    const doc = new FakeDocument();
    const plain = doc.addInput('a', 'text');
    const secret = doc.addInput('b', 'password');
    lock.attach(plain, { document: doc });
    lock.attach(secret, { document: doc });
    expect([plain.type, plain.readOnly, textButton(plain).style.display]).toEqual(['text', false, 'none']);
    expect([secret.type, secret.readOnly, textButton(secret).style.display]).toEqual(['password', false, 'none']);
  });

  it('[보기]는 값을 보이게 하고 고칠 수 있게, [가리기]는 다시 가리고 잠근다(고친 값은 유지)', () => {
    const lock = loadLock();
    const doc = new FakeDocument();
    const input = doc.addInput('k', 'password', 'real-value');
    lock.attach(input, { document: doc });
    const button = textButton(input);

    button.click();
    expect([input.type, input.readOnly, button.textContent]).toEqual(['text', false, '가리기']);
    input.value = 'edited-value';
    button.click();
    expect([input.type, input.readOnly, button.textContent, input.value]).toEqual(['password', true, '보기', 'edited-value']);
  });

  it('보인 상태에서 다 지우고 [가리기]를 누르면 빈 칸으로 열려 있다', () => {
    const lock = loadLock();
    const doc = new FakeDocument();
    const input = doc.addInput('k', 'text', 'real-value');
    lock.attach(input, { document: doc });
    const button = textButton(input);
    button.click();
    input.value = '';
    button.click();
    expect([input.type, input.readOnly, button.style.display]).toEqual(['text', false, 'none']);
  });

  it('가림은 type 으로만 한다 — value 는 어느 상태에서도 원문이고 소스에 가림 글자가 없다', () => {
    const lock = loadLock();
    const doc = new FakeDocument();
    const input = doc.addInput('k', 'text', 'real-value');
    lock.attach(input, { document: doc });
    const seen = [input.value];
    textButton(input).click();
    seen.push(input.value);
    textButton(input).click();
    seen.push(input.value);
    expect(seen).toEqual(['real-value', 'real-value', 'real-value']);
    expect(fs.readFileSync(LOCK_FILE, 'utf8')).not.toMatch(/[•●]|\*{3,}/);
  });

  it('syncAll: 나중에 코드가 값을 채우면 잠기고, 화면에서 사라진 칸은 정리된다', () => {
    const lock = loadLock();
    const doc = new FakeDocument();
    const kept = doc.addInput('kept', 'text');
    const gone = doc.addInput('gone', 'text', 'x');
    lock.attach(kept, { document: doc });
    lock.attach(gone, { document: doc });
    kept.value = 'filled-later';
    gone.parentNode!.remove();
    lock.syncAll();
    expect([kept.type, kept.readOnly]).toEqual(['password', true]);
    expect(lock.isLocked(gone)).toBe(false);
  });

  it('lockFilled: 값이 있는 칸만 다시 잠근다', () => {
    const lock = loadLock();
    const doc = new FakeDocument();
    const filled = doc.addInput('f', 'text', 'v');
    const empty = doc.addInput('e', 'text');
    lock.attach(filled, { document: doc });
    lock.attach(empty, { document: doc });
    textButton(filled).click();
    lock.lockFilled([filled, empty]);
    expect([filled.readOnly, filled.type, empty.readOnly]).toEqual([true, 'password', false]);
  });

  it('attach 는 한 칸에 한 번만 단추를 만든다', () => {
    const lock = loadLock();
    const doc = new FakeDocument();
    const input = doc.addInput('k', 'text', 'v');
    lock.attach(input, { document: doc });
    lock.attach(input, { document: doc });
    expect(input.parentNode!.children.filter((c) => c.tagName === 'BUTTON')).toHaveLength(1);
  });

  it('attachDefaults 는 키 칸 8개를 찾아 붙이고 없는 칸은 건너뛴다', () => {
    const lock = loadLock();
    const doc = new FakeDocument();
    Object.values(IDS).slice(0, 5).forEach((id) => doc.addInput(id, 'text'));
    expect(lock.attachDefaults(doc)).toBe(5);
    expect([...lock.FIELD_IDS].sort()).toEqual(Object.values(IDS).sort());
  });
});

describe('설정 화면 안에서 (진짜 불러오기 · 저장 · 연결 확인 코드)', () => {
  const stored = {
    naverClientId: 'test-naver-id', naverClientSecret: 'test-naver-secret', youtubeApiKey: 'test-youtube',
    naverSearchAdAccessLicense: 'test-license', naverSearchAdSecretKey: 'test-ad-secret', naverSearchAdCustomerId: '1234567',
    naverApiHubKeyId: 'TEST-HUB-ID', naverApiHubKey: 'test-hub-key',
    naverApiHubKeyPool: [{ keyId: 'TEST-POOL-ID', key: 'test-pool-key' }],
  };
  const make = (response: Record<string, any> | null, probe: Record<string, any> = { ok: true, detail: 'ok' }) =>
    openSettingsScreen(async (channel: string) => {
      if (channel === 'check-api-keys') return response;
      if (channel === 'save-keyword-settings') return { success: true };
      if (channel === 'probe-naver-api-hub') return probe;
      return { ok: true, states: [] };
    });
  const keyInputs = (screen: ReturnType<typeof make>) => [
    ...Object.values(IDS).map((id) => screen.input(id)),
    ...screen.poolRows().flatMap((row) => [row.querySelector('.naverApiHubPoolKeyId')!, row.querySelector('.naverApiHubPoolKey')!]),
  ];

  it('불러온 뒤 저장된 값이 있는 칸은 전부 가려지고 잠기며 값은 그대로다', async () => {
    const screen = make(stored);
    await screen.load();
    const inputs = keyInputs(screen);
    expect(inputs).toHaveLength(10);
    for (const input of inputs) {
      expect([input.type, input.readOnly, screen.lockButton(input)!.textContent]).toEqual(['password', true, '보기']);
    }
    expect(screen.input(IDS.hubKey).value).toBe('test-hub-key');
    expect(screen.poolRows()[0].querySelector('.naverApiHubPoolKey')!.value).toBe('test-pool-key');
  });

  it('값이 없는 칸은 잠기지 않고 바로 입력할 수 있다', async () => {
    const screen = make({});
    await screen.load();
    for (const input of keyInputs(screen)) expect(input.readOnly).toBe(false);
    expect(screen.input(IDS.naverId).type).toBe('text');
  });

  it('다른 계정 키 줄도 [보기]로 열어 고치고 다시 가릴 수 있다', async () => {
    const screen = make(stored);
    await screen.load();
    const key = screen.poolRows()[0].querySelector('.naverApiHubPoolKey')!;
    screen.lockButton(key)!.click();
    expect([key.type, key.readOnly]).toEqual(['text', false]);
    key.value = 'test-pool-key-edited';
    screen.lockButton(key)!.click();
    expect([key.type, key.readOnly, key.value]).toEqual(['password', true, 'test-pool-key-edited']);
  });

  it('[저장]이 끝나면 열어 둔 칸도, 새로 입력한 칸도 값을 유지한 채 다시 잠긴다', async () => {
    const screen = make({});
    await screen.load();
    screen.input(IDS.naverId).value = 'typed-naver-id';
    await screen.save();
    expect([screen.input(IDS.naverId).type, screen.input(IDS.naverId).readOnly, screen.input(IDS.naverId).value])
      .toEqual(['password', true, 'typed-naver-id']);

    const open = make(stored);
    await open.load();
    open.lockButton(open.input(IDS.hubKey))!.click();
    await open.save();
    expect([open.input(IDS.hubKey).type, open.input(IDS.hubKey).readOnly, open.input(IDS.hubKey).value]).toEqual(['password', true, 'test-hub-key']);
  });

  it('허브 [연결 확인]이 성공하면 두 칸이 값을 유지한 채 잠기고, 실패하면 그대로 열려 있다', async () => {
    const ok = make({});
    await ok.load();
    ok.input(IDS.hubKeyId).value = 'TYPED-ID';
    ok.input(IDS.hubKey).value = 'typed-key';
    await ok.win.probeNaverApiHubKeys();
    for (const id of [IDS.hubKeyId, IDS.hubKey]) expect([ok.input(id).type, ok.input(id).readOnly]).toEqual(['password', true]);
    expect([ok.input(IDS.hubKeyId).value, ok.input(IDS.hubKey).value]).toEqual(['TYPED-ID', 'typed-key']);

    const bad = make({}, { ok: false, detail: '실패' });
    await bad.load();
    bad.input(IDS.hubKeyId).value = 'TYPED-ID';
    bad.input(IDS.hubKey).value = 'typed-key';
    await bad.win.probeNaverApiHubKeys();
    expect([bad.input(IDS.hubKeyId).readOnly, bad.input(IDS.hubKey).readOnly]).toEqual([false, false]);
  });

  it('다른 계정 줄의 [연결 확인]이 성공하면 그 줄만 잠긴다', async () => {
    const screen = make(stored);
    await screen.load();
    screen.win.addNaverApiHubPoolRow({}, '확인 필요');
    const [saved, fresh] = screen.poolRows();
    fresh.querySelector('.naverApiHubPoolKeyId')!.value = 'NEW-ID';
    fresh.querySelector('.naverApiHubPoolKey')!.value = 'new-key';
    await screen.win.probeNaverApiHubPoolRow(fresh);
    expect(fresh.querySelector('.naverApiHubPoolKey')!.readOnly).toBe(true);
    expect(fresh.querySelector('.naverApiHubPoolKey')!.value).toBe('new-key');
    expect(saved.querySelector('.naverApiHubPoolKey')!.readOnly).toBe(true);
  });
});

describe('HTML 연결', () => {
  it('화면이 secret-field-lock.js 를 불러오고 파일이 있다(CSP 가 self 스크립트를 허용)', () => {
    expect(localScriptSources()).toContain('secret-field-lock.js');
    expect(fs.existsSync(LOCK_FILE)).toBe(true);
    expect(HTML).toMatch(/Content-Security-Policy[^>]*script-src 'self'/);
  });

  it('잠그는 칸 8개가 모두 HTML 에 있다', () => {
    for (const id of Object.values(IDS)) expect(HTML, id).toContain(`id="${id}"`);
  });

  it('새 소스 파일은 300줄을 넘기지 않는다', () => {
    expect(fs.readFileSync(LOCK_FILE, 'utf8').split('\n').length).toBeLessThanOrEqual(300);
  });
});
