import type { AddressInfo } from 'net';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createWebBridge } from '../../main/web-bridge';
import type { AffiliateOperatorDeps } from '../../main/affiliate-operator-routes';

const id = 'owner-A';
const state = { operatorUserId: id, coupangConfigured: false, running: false, lastRunAt: null, spaceId: '' };
const api: AffiliateOperatorDeps = {
  status: vi.fn(async user => user === id ? state : null), confirm: vi.fn(async () => true), start: vi.fn(async () => '완료'),
};
const server = createWebBridge({ affiliateOperator: api, appVersion: 'test', getAgentStatuses: async () => [], forgeInsights: async () => ({}) });
let base: string;
const headers = { origin: 'https://leaderspro.kr', 'x-leword-user': id, 'content-type': 'application/json' };
beforeAll(async () => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/affiliate-operator/`;
});
afterAll(async () => new Promise<void>(resolve => server.close(() => resolve())));
beforeEach(() => vi.clearAllMocks());

it('공식 출처와 동일 운영자만 상태를 읽고 preflight에 회원 헤더를 허용한다', async () => {
  expect(await (await fetch(base + 'status', { headers })).json()).toEqual({ ok: true, operator: true, ...state });
  for (const h of [{}, { ...headers, origin: 'http://localhost:5173' }, { ...headers, origin: 'chrome-extension://' + 'a'.repeat(32) }, { ...headers, 'x-leword-user': 'member' }]) {
    const res = await fetch(base + 'status', { headers: h });
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain(id);
  }
  const preflight = await fetch(base + 'login', { method: 'OPTIONS', headers: { Origin: headers.origin, 'Access-Control-Request-Headers': 'x-leword-user' } });
  expect(preflight.headers.get('access-control-allow-headers')).toContain('x-leword-user');
});

it('허용 입력만 네이티브 확인 후 해당 플랫폼 처리기에 전달한다', async () => {
  const post = (route: string, data: unknown) => fetch(base + route, { method: 'POST', headers, body: JSON.stringify(data) });
  for (const command of [{ platform: 'bad' }, { platform: 'toss', spaceId: '22' }, { platform: 'brandconnect', spaceId: 'abc' }, { platform: 'toss', url: 'arbitrary' }]) {
    expect((await post('login', command)).status).toBe(400);
  }
  expect((await post('coupang', { accessKey: 'x' })).status).toBe(400);
  expect(api.confirm).not.toHaveBeenCalled();
  expect((await post('login', { platform: 'brandconnect', spaceId: '12345' })).status).toBe(200);
  expect(api.start).toHaveBeenCalledWith({ platform: 'brandconnect', spaceId: '12345' });
  vi.mocked(api.confirm).mockResolvedValueOnce(false);
  expect((await post('login', { platform: 'toss' })).status).toBe(403);
  vi.mocked(api.status).mockResolvedValueOnce(state).mockResolvedValueOnce(null);
  expect((await post('coupang', { accessKey: 'test-access', secretKey: 'test-secret' })).status).toBe(403);
  expect(api.start).toHaveBeenCalledTimes(1);
  const result = await post('coupang', { accessKey: 'test-access', secretKey: 'test-secret' });
  expect(result.status).toBe(200);
  expect(await result.text()).not.toContain('test-secret');
});
