import * as os from 'os';
import * as path from 'path';
import { syncBuiltinESMExports } from 'module';
import { afterEach, expect, it } from 'vitest';

const fs = require('fs');
const realOpen = fs.openSync;
afterEach(() => { fs.openSync = realOpen; syncBuiltinESMExports(); delete process.env['LEWORD_NAVER_OPENAPI_QUOTA_STATE_FILE']; });

// Windows answers EPERM while another process is deleting the lock file; that is "busy", not a broken disk.
it('waits for the quota lock when Windows says EPERM for a moment', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'leword-quota-lock-'));
  const file = path.join(folder, 'quota', 'state.json');
  process.env['LEWORD_NAVER_OPENAPI_QUOTA_STATE_FILE'] = file;
  let refused = 0;
  fs.openSync = (target: string, ...rest: unknown[]) => {
    if (String(target).endsWith('.lock') && refused < 2) { refused += 1; throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }); }
    return realOpen(target, ...rest);
  };
  syncBuiltinESMExports();
  const { markNaverBlogOpenApiQuotaBlocked } = await import('../naver-blog-api');
  markNaverBlogOpenApiQuotaBlocked({ clientId: 'a', clientSecret: 'b', label: 'x' } as any, Date.now());
  expect(refused).toBe(2);
  expect(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).blockedUntilByKey)).toHaveLength(1);
  fs.rmSync(folder, { recursive: true, force: true });
});
