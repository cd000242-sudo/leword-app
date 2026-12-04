import type { IncomingMessage, ServerResponse } from 'http';

export type OperatorCommand = { platform: 'toss' | 'brandconnect'; spaceId?: string } | { accessKey: string; secretKey: string };
export interface OperatorStatus { operatorUserId: string; coupangConfigured: boolean; spaceId: string; running: boolean; lastRunAt: string | null; message?: string }
export interface AffiliateOperatorDeps {
  status(user: string): Promise<OperatorStatus | null>;
  confirm(user: string, command: OperatorCommand): Promise<boolean>;
  start(command: OperatorCommand): Promise<string>;
}
export const OPERATOR_PREFIX = '/v1/affiliate-operator/';
export const officialOperatorOrigin = (origin: string) => origin === 'https://leaderspro.kr' || origin === 'https://www.leaderspro.kr';
type Helpers = { readBody(req: IncomingMessage, max?: number): Promise<string>; json(res: ServerResponse, code: number, body: unknown): void };

export async function handleOperatorRoute(req: IncomingMessage, res: ServerResponse, deps: AffiliateOperatorDeps, { readBody, json }: Helpers): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  const deny = () => json(res, 403, { ok: false, operator: false });
  const user = req.headers['x-leword-user'];
  if (!officialOperatorOrigin(String(req.headers.origin)) || typeof user !== 'string' || !user || user.length > 256) return deny();
  let id: string;
  try { id = decodeURIComponent(user); } catch { return deny(); }
  const path = req.url?.slice(OPERATOR_PREFIX.length);
  if (!(path === 'status' && req.method === 'GET') && !(req.method === 'POST' && (path === 'login' || path === 'coupang'))) {
    return json(res, 404, { ok: false });
  }
  try {
    const status = await deps.status(id);
    if (!status || status.operatorUserId !== id) return deny();
    if (path === 'status') {
      const { operatorUserId, coupangConfigured, running, spaceId, lastRunAt, message } = status;
      return json(res, 200, { ok: true, operator: true, operatorUserId, coupangConfigured, running, spaceId, lastRunAt, message });
    }
    if (String(req.headers['content-type']).split(';')[0].trim().toLowerCase() !== 'application/json') return json(res, 415, { ok: false });
    let body;
    try { body = JSON.parse(await readBody(req, 2048)); } catch { return json(res, 400, { ok: false }); }
    const obj = body && typeof body === 'object' && !Array.isArray(body);
    const secret = (value: unknown) => typeof value === 'string' && /^[!-~]{8,256}$/.test(value);
    const valid = obj && (path === 'login' ? Object.keys(body).every(k => k === 'platform' || k === 'spaceId') &&
        (body.platform === 'toss' || body.platform === 'brandconnect') && (body.spaceId === undefined || (body.platform === 'brandconnect' && typeof body.spaceId === 'string' && /^\d{1,32}$/.test(body.spaceId)))
      : Object.keys(body).length === 2 && secret(body.accessKey) && secret(body.secretKey));
    if (!valid) return json(res, 400, { ok: false, message: '입력값을 확인해 주세요.' });
    if (path === 'login' && status.running) return json(res, 409, { ok: false, message: '제휴 작업이 진행 중입니다.' });
    if (!await deps.confirm(id, body)) return deny();
    const active = await deps.status(id);
    if (active?.operatorUserId !== id) return deny();
    const message = await deps.start(body);
    json(res, 200, { ok: true, operator: true, message });
  } catch { json(res, 503, { ok: false, message: '앱에서 제휴 연결 작업을 완료하지 못했습니다.' }); }
}
