import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { EventEmitter } from 'events';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';

const probe = vi.hoisted(() => ({ dir: '', valid: true, close: () => {}, stages: [] as any[], publications: [] as any[] }));
vi.mock('electron', () => ({ app: { getPath: () => probe.dir, getAppPath: () => process.cwd() }, Notification: { isSupported: () => false } }));
vi.mock('../../main/affiliate-session-store', () => ({ loadSessionCookies: () => [] }));
vi.mock('../../main/affiliate-publisher', () => ({
  isAffiliatePublishingEnabled: () => true, publishAffiliateSnapshot: async (snapshot: any) => {
    probe.publications.push(snapshot); return { status: 'published', reason: 'published' };
  },
}));
vi.mock('child_process', () => ({ spawn: (_exe: string, args: string[], opts: any) => {
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
  const profile = opts.env.LEWORD_AFFILIATE_PROFILE_DIR;
  const platform = args.find(v => v.startsWith('--sites='))?.slice(8);
  const name = path.basename(args[2]);
  probe.stages.push({ name, platform, profile, chrome: opts.env.LEWORD_AFFILIATE_CHROME });
  setImmediate(() => {
    if (args.includes('--login')) {
      fs.mkdirSync(profile, { recursive: true });
      probe.close = () => child.emit('close', 0);
      child.stdout.emit('data', Buffer.from('[affiliate-login-opened]'));
      return;
    }
    if (name === 'affiliate-refresh.js') {
      const file = path.join(opts.cwd, 'tmp', 'affiliate-campaigns-public.json');
      const snapshot = JSON.parse(fs.readFileSync(file, 'utf8'));
      const at = new Date().toISOString();
      if (probe.valid) {
        snapshot.collectedAt = snapshot.checkedAt = at;
        snapshot.sites[platform] = { collectedAt: at, checkedAt: at, status: 'ready', items: [{ name: platform + '-fresh' }] };
      }
      fs.writeFileSync(file, JSON.stringify(snapshot));
      child.emit('close', probe.valid ? 0 : 3);
    } else child.emit('close', 0);
  });
  return child;
} }));
import { openOperatorPlatform, operatorCollectorState, runAffiliateCycle } from '../../main/handlers/affiliate-local';
const work = () => path.join(probe.dir, 'affiliate-local');
const settings = () => path.join(work(), 'settings.json');
const snapshot = () => path.join(work(), 'tmp', 'affiliate-campaigns-public.json');
const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
beforeEach(() => {
  probe.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lw-connect-test-'));
  probe.valid = true; probe.stages = []; probe.publications = [];
  fs.mkdirSync(path.dirname(snapshot()), { recursive: true });
  fs.writeFileSync(settings(), JSON.stringify({ profilePath: work(), spaceId: '222' }));
  fs.writeFileSync(snapshot(), JSON.stringify({ collectedAt: '2020-01-01T00:00:00Z', sites: { brandconnect: { items: [{ name: 'old-brand' }] }, toss: { items: [{ name: 'old-toss' }] } } }));
});
afterEach(() => fs.rmSync(probe.dir, { recursive: true, force: true }));

it('창을 취소하면 기존 수집 프로필·상품·스페이스 ID를 유지한다', async () => {
  const before = read(snapshot());
  probe.valid = false;
  await openOperatorPlatform('brandconnect', '333');
  expect(read(settings())).toEqual({ profilePath: work(), spaceId: '222' });
  probe.close();
  await vi.waitFor(() => expect(operatorCollectorState().running).toBe(false));
  expect(probe.stages.map(s => s.name)).toEqual(['affiliate-campaigns.js', 'affiliate-refresh.js']);
  expect(read(settings())).toEqual({ profilePath: work(), spaceId: '222' });
  expect(read(snapshot())).toEqual(before);
  expect(probe.publications).toHaveLength(0);
});

it('창을 닫자마자 같은 프로필에서 수집·보강·발행하며 다음 예약 회차도 해당 프로필을 사용한다', async () => {
  await openOperatorPlatform('brandconnect', '333');
  probe.close();
  await vi.waitFor(() => expect(operatorCollectorState().running).toBe(false));
  const { platformProfiles, spaceId } = read(settings());
  expect(spaceId).toBe('333');
  expect(probe.stages.map(s => s.name)).toEqual(['affiliate-campaigns.js', 'affiliate-refresh.js', 'affiliate-enrich.js']);
  expect(probe.stages[0].profile).toBe(platformProfiles.brandconnect);
  expect(probe.stages[1].profile).toBe(platformProfiles.brandconnect);
  expect(probe.publications).toHaveLength(1);
  expect(Object.keys(probe.publications[0].sites)).toEqual(['brandconnect']);
  expect(read(snapshot()).sites.toss.items[0].name).toBe('old-toss');
  await runAffiliateCycle('scheduled');
  const next = probe.stages.slice(3).filter(s => s.name === 'affiliate-refresh.js');
  expect(next.map(s => [s.platform, s.profile])).toEqual([['toss', work()], ['brandconnect', platformProfiles.brandconnect]]);
  expect(next[1].chrome).toBe(probe.stages[0].chrome);
});
