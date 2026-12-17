import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { topBlogsFromDailies, topBlogsPayload } from '../advisor/homefeed-top-blogs';
import { publishHomefeedTopBlogs } from '../../main/homefeed-top-blogs-publisher';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const cli = require('../../../scripts/homefeed-top-blogs.cjs');

const sha = 'b'.repeat(40);
const now = () => new Date('2026-10-28T06:00:00Z');
const dailies = [
  { day: '2026-10-25', homefeedTitles: [{ title: 'a', url: 'https://blog.naver.com/Alpha/111?x=1' }, { title: 'b', url: 'https://cafe.naver.com/zzz/1' }], homefeedWeek: [] },
  { day: '2026-10-26', homefeedTitles: [{ title: 'a', url: 'http://blog.naver.com/alpha/111' }, { title: 'c', url: 'https://blog.naver.com/beta/222' }],
    homefeedWeek: [{ day: '2026-10-24', rank: 3, title: 'a', url: 'https://blog.naver.com/alpha/111' }, { day: '2026-10-26', rank: 1, title: 'd', url: 'https://blog.naver.com/alpha/333' }] },
  null,
];
const encoded = (value: unknown) => JSON.stringify({ sha, size: JSON.stringify(value).length, encoding: 'base64', content: Buffer.from(JSON.stringify(value)).toString('base64') });
function harness(remote: unknown | 404) {
  const gh = vi.fn(async (args: string[], _input?: string) => {
    if (args.includes('PUT')) return '{}';
    if (remote === 404) { const e: any = new Error('github_request_failed'); e.status = 404; throw e; }
    return encoded(remote);
  });
  return { gh, deps: { isOwner: async () => true, now, gh } };
}
const written = (gh: ReturnType<typeof vi.fn>) => {
  const call = gh.mock.calls.find(([args]) => (args as string[]).includes('PUT'))!;
  const body = JSON.parse(call[1] as string);
  return { body, payload: JSON.parse(Buffer.from(body.content, 'base64').toString('utf8')) };
};

const hashOf = (post: number) => createHash('sha256').update('https://blog.naver.com/alpha/' + post).digest('hex');
const keys = [{ day:'2026-10-26', rank:1, hash:hashOf(333) }, { day:'2026-10-24', rank:3, hash:hashOf(111) }];

describe('홈판 상위 글 대조용 공개 키', () => {
  it('어드바이저 전체 상위의 게시물 해시와 날짜·순위만 보낸다', async () => {
    const mine = {url:'https://blog.naver.com/secret/999', title:'private', day:'2026-10-26', rank:1};
    const mixed = {...dailies[1], channelId:'private', posts:[mine], myHomefeedHits:[mine]};
    const {gh,deps}=harness(404);
    await publishHomefeedTopBlogs([mixed],deps);
    const {payload}=written(gh);
    expect(payload.publicRankKeys).toEqual(keys);
    expect(JSON.stringify(payload)).not.toMatch(/https?:|private|secret|channelId|title|myHomefeedHits/);
    expect(topBlogsPayload([dailies[0]],now()).publicRankKeys).toEqual([]);
  });

  it('KST 전날부터 7일만 반영하고 모바일·PostView 주소, 중복과 잘못된 순위를 가려낸다', () => {
    const complete = new Date('2026-10-27T15:00:00Z');
    const base = { day:'2026-10-27', rank:1, url:'http://m.blog.naver.com/ALPHA/111?tag=private#fragment' };
    const merged = {day:base.day, homefeedWeek:[
      {...base,day:'2026-10-20'}, {...base,day:'2026-10-28'}, {...base,day:'2026-10-29'}, {...base,day:'10/27/26'},
      {...base,day:'2026-10-21',rank:20,url:'https://blog.naver.com/PostView.naver?blogId=Alpha&logNo=333'},
      {...base,rank:4,url:'https://blog.naver.com/PostView.naver?blogId=alpha&logNo=22&logNo=33'},
      {...base,rank:5,url:'https://blog.naver.com/alpha/0'}, {...base,rank:6,url:'https://foo.test/blog.naver.com/alpha/24'},
      {...base,rank:7,url:'https://blog.naver.com/alpha/11/../42'}, {...base,rank:8,url:'https://blog.naver.com/alpha/1\n2'},
      {...base,rank:9,url:'https://blog.naver.com/alpha/12?secret=q'}, base, {...base,rank:2}, {...base,day:'2026-10-26',rank:13},
      ...[0, 21, 0.5, NaN, null, '5'].map(rank=>({...base, rank, url:'https://blog.naver.com/alpha/456'})),
    ]};
    const result = topBlogsPayload([merged, merged] as any, complete);
    expect(cli.topBlogsFromDailies([merged])).toEqual(result.blogs);
    expect(result.publicRankKeys).toEqual([
      {day:base.day,rank:1,hash:hashOf(111)}, {day:base.day,rank:9,hash:hashOf(12)},
      {day:'2026-10-26',rank:13,hash:hashOf(111)}, {day:'2026-10-21',rank:20,hash:hashOf(333)}
    ]);
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it('게시물 키만 달라진 첫 갱신과 새 순위도 발행하되 계정 판정이 실패하면 읽거나 쓰지 않는다', async () => {
    const payload = topBlogsPayload(dailies,now());
    const previous = harness({...payload,publicRankKeys:undefined});
    expect((await publishHomefeedTopBlogs(dailies,previous.deps)).status).toBe('published');
    expect(written(previous.gh).payload.publicRankKeys).toEqual(keys);
    const corrected = harness({...payload,publicRankKeys:[{...keys[0],rank:10},keys[1]]});
    expect((await publishHomefeedTopBlogs(dailies,corrected.deps)).status).toBe('published');
    const denied = harness(404);
    expect((await publishHomefeedTopBlogs(dailies,{...denied.deps,isOwner:async()=>{throw Error('denied')}})).reason).toBe('not_owner_pc');
    expect(denied.gh).not.toHaveBeenCalled();
  });

  it('CI는 원본 파일에서 유효한 순위 키만 읽고 구버전과 손상된 파일은 빈 목록으로 처리한다', () => {
    const dir=mkdtempSync(join(tmpdir(),'public-ranks-'));
    const file=join(dir,'data.json');
    try {
      const read=(v:unknown)=>{writeFileSync(file,JSON.stringify(v));return cli.readPublicRankKeys(file,now().toISOString());};
      expect(read({blogs:{alpha:[]}})).toEqual([]);
      expect(read({source:'unknown',publicRankKeys:keys})).toEqual([]);
      const payload=topBlogsPayload(dailies,now());
      expect(read(payload)).toEqual(keys);
      const mixed = [
        {...keys[0],title:'private',url:'private'},keys[0],keys[1],
        {...keys[0], rank:9,hash:'z'.repeat(64)}, {...keys[0], rank:10,hash:'c'},
        {...keys[0], rank:5,day:'2026-10-28'}, {...keys[0],rank:5,day:'2026-10-20'},
        {...keys[0], rank:5,day:'2026-99-00'}, {...keys[0],rank:0}, {...keys[0],rank:21}, null
      ];
      expect(read({...payload,publicRankKeys:mixed})).toEqual(keys);
      writeFileSync(file,'{');
      expect(cli.readPublicRankKeys(file,now().toISOString())).toEqual([]);
    } finally {unlinkSync(file); rmdirSync(dir);}
  });
});

describe('홈판 상위 이력 — 블로그별 처음 잡힌 날', () => {
  it('글마다 가장 이른 날 한 번, 블로그 아이디는 소문자, 블로그 글이 아닌 주소는 뺀다', () => {
    expect(topBlogsFromDailies(dailies)).toEqual({ alpha: ['2026-10-24', '2026-10-26'], beta: ['2026-10-26'] });
  });
  it('손으로 뽑는 CLI(scripts/homefeed-top-blogs.cjs)와 같은 꼴이다 — 판 수집이 같은 파일을 읽는다', () => {
    expect(topBlogsFromDailies(dailies)).toEqual(cli.topBlogsFromDailies(dailies));
    const p = topBlogsPayload(dailies, now());
    expect(p).toMatchObject({ window: { from: '2026-10-24', to: '2026-10-26' }, blogCount: 2, postCount: 3 });
    // 판 수집 쪽 읽기(readTopBlogs)가 블로그 → 횟수로 받는다.
    const fs = require('fs'); const os = require('os'); const path = require('path');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'top-blogs-')), 'x.json');
    fs.writeFileSync(file, JSON.stringify(p));
    expect([...cli.readTopBlogs(file)]).toEqual([['alpha', 2], ['beta', 1]]);
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  });
});

describe('홈판 상위 이력 자동 발행', () => {
  it('주인 PC 가 아니면 GitHub 를 부르지 않는다', async () => {
    const { gh } = harness(404);
    expect(await publishHomefeedTopBlogs(dailies, { isOwner: async () => false, now, gh })).toEqual({ status: 'skipped', reason: 'not_owner_pc' });
    expect(gh).not.toHaveBeenCalled();
  });
  it('상위 기록이 없으면 빈 파일로 덮지 않는다', async () => {
    const { gh, deps } = harness(404);
    expect((await publishHomefeedTopBlogs([{ day: '2026-10-26', homefeedTitles: [], homefeedWeek: [] }], deps)).reason).toBe('no_homefeed_tops');
    expect(gh).not.toHaveBeenCalled();
  });
  it('원격 파일을 원격 sha 로 바꿔 올린다(leword-app main 의 data/homefeed-top-blogs.json)', async () => {
    const { gh, deps } = harness({ window: { from: '2026-09-24', to: '2026-10-25' }, blogs: { alpha: ['2026-10-24'] } });
    expect(await publishHomefeedTopBlogs(dailies, deps)).toEqual({ status: 'published', reason: 'top_blogs_published' });
    const { body, payload } = written(gh);
    expect(body.sha).toBe(sha);
    expect(body.branch).toBe('main');
    expect(payload.blogs).toEqual({ alpha: ['2026-10-24', '2026-10-26'], beta: ['2026-10-26'] });
    expect(gh.mock.calls.every(([args]) => (args as string[]).some((a) => a.startsWith('repos/cd000242-sudo/leword-app/contents/data/homefeed-top-blogs.json')))).toBe(true);
  });
  it('원격이 더 최근 날짜까지 담고 있으면 덮지 않고, 같은 내용이면 커밋하지 않는다', async () => {
    const newer = harness({ window: { to: '2026-10-27' }, blogs: {} });
    expect((await publishHomefeedTopBlogs(dailies, newer.deps)).reason).toBe('newer_remote');
    const same = harness(topBlogsPayload(dailies, now()));
    expect((await publishHomefeedTopBlogs(dailies, same.deps)).reason).toBe('already_published');
    for (const h of [newer, same]) expect(h.gh.mock.calls.some(([args]) => (args as string[]).includes('PUT'))).toBe(false);
  });
  it('원격 파일이 없으면 sha 없이 새로 만든다', async () => {
    const { gh, deps } = harness(404);
    expect((await publishHomefeedTopBlogs(dailies, deps)).status).toBe('published');
    expect(written(gh).body.sha).toBeUndefined();
  });
  it('GitHub 실패는 사유만 남기고 던지지 않는다', async () => {
    const gh = vi.fn(async () => { throw new Error('boom'); });
    expect(await publishHomefeedTopBlogs(dailies, { isOwner: async () => true, now, gh })).toEqual({ status: 'failed', reason: 'github_publication_failed' });
  });
});
