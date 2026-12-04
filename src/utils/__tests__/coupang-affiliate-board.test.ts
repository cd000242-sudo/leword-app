import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectOperatorCoupangBoard, projectCoupangBoard, publishCoupangBoard } from '../../main/coupang-affiliate-board';
import { fetchCoupangGoldbox } from '../coupang-partners';

vi.mock('../../main/affiliate-operator-keys', () => ({ readOperatorCoupangKeys: vi.fn() }));
vi.mock('../environment-manager', () => ({
  EnvironmentManager: { getInstance: () => ({ getConfig: () => ({ naverSearchAdAccessLicense: 'measurement-fixture' }) }) },
}));
vi.mock('../coupang-partners', () => ({
  fetchCoupangGoldbox: vi.fn(), simplifyTitleForCoupangSearch: () => '주방 선반',
}));

const now = Date.parse('2026-12-03T10:00:00Z');
const observed = {
  name: '주방 접이식 선반', keyword: '주방 선반', source: '생활용품',
  measuredAt: new Date(now - 3600000).toISOString(), image: 'https://thumbnail2.coupangcdn.com/item/a.jpeg?tracking=operator',
  rawUrl: 'https://www.coupang.com/vp/products/42?itemId=67&subId=operator', url: 'https://link.coupang.com/a/affiliate',
  searchVolume: 1300, documentCount: 200, serpTop: { sampled: 10, partial: 2, exact: 1 }, secretKey: 'never-public',
};

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
describe('공용 쿠팡 상품', () => {
  it('관측 날짜와 실측값을 유지하고 설치자 링크·임의 필드·만료 행을 제외한다', () => {
    const board = projectCoupangBoard([observed, observed, { ...observed, rawUrl: null }, {
      ...observed, rawUrl: 'https://www.coupang.com/vp/products/9', measuredAt: new Date(now - 72 * 3600000).toISOString(),
    }], now);
    expect(board.products).toHaveLength(1);
    expect(board.collectedAt).toBe(observed.measuredAt);
    expect(board.products[0]).toMatchObject({ url: 'https://www.coupang.com/vp/products/42?itemId=67',
      image: 'https://thumbnail2.coupangcdn.com/item/a.jpeg', searchVolume: 1300, documentCount: 200, serpTop: observed.serpTop });
    expect(JSON.stringify(board)).not.toMatch(/operator|link\.coupang|never-public/);
  });

  it('운영 쿠팡 키와 검색광고 키를 실측 Worker로만 보내고 골드박스 폴백은 실측값을 비운다', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const post = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ok: true, products: [observed]}) })
      .mockRejectedValueOnce(new Error('worker temporarily unavailable'));
    vi.stubGlobal('fetch', post);
    const keys = { accessKey: 'owner-access-fixture', secretKey: 'owner-secret-fixture' };
    expect((await collectOperatorCoupangBoard(keys)).products[0].searchVolume).toBe(1300);
    expect(JSON.parse(post.mock.calls[0][1].body).keys).toMatchObject({ coupangAccessKey: keys.accessKey, searchAdLicense: 'measurement-fixture' });
    expect(post.mock.calls[0][0]).toBe('https://leword-keyword-api.leword.workers.dev/');
    vi.restoreAllMocks();
    vi.mocked(fetchCoupangGoldbox).mockResolvedValueOnce([{ productId: 5, productName: '접이식 선반', productPrice: 15000,
      productImage: '', productUrl: 'https://link.coupang.com/a/operator', rank: 1, isRocket: false, source: 'goldbox' }]);
    const fallback = await collectOperatorCoupangBoard(keys);
    expect(fallback.products[0]).toMatchObject({ searchVolume: null, documentCount: null, url: 'https://www.coupang.com/vp/products/5' });
  });

  it('기존 파일이 없으면 최초 발행하고, 최신 파일과 빈 수집 결과는 덮어쓰지 않는다', async () => {
    const board = projectCoupangBoard([observed], now);
    const gh = vi.fn().mockRejectedValueOnce(Object.assign(Error('missing'), {status: 404})).mockResolvedValueOnce('{}');
    expect((await publishCoupangBoard(board, gh)).status).toBe('published');
    const payload = JSON.parse(gh.mock.calls[1][1]);
    expect(payload.sha).toBeUndefined();
    expect(JSON.parse(Buffer.from(payload.content, 'base64').toString('utf8'))).toEqual(board);
    expect(gh.mock.calls[1][0]).toContain('repos/cd000242-sudo/naver/contents/spa/public/data/coupang-affiliate-board.json');
    gh.mockResolvedValueOnce(JSON.stringify({sha: 'a'.repeat(40), encoding: 'base64', content: payload.content}));
    expect((await publishCoupangBoard(board, gh)).reason).toBe('already_published');
    expect((await publishCoupangBoard(projectCoupangBoard([], now), gh)).reason).toBe('no_products');
    expect(gh).toHaveBeenCalledTimes(3);
  });

  it('직접 수집 폴백에서도 기존 유효한 키워드 실측 시각은 보존하고 SHA 충돌은 재조회한다', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const previous = projectCoupangBoard([observed], now);
    const latest = projectCoupangBoard([{ ...observed, searchVolume: null, documentCount: null, measuredAt: new Date(now).toISOString() }], now);
    const meta = JSON.stringify({sha: 'a'.repeat(40), encoding: 'base64', content: Buffer.from(JSON.stringify(previous)).toString('base64')});
    const gh = vi.fn().mockResolvedValueOnce(meta).mockRejectedValueOnce(Object.assign(Error('conflict'), {status: 409}))
      .mockResolvedValueOnce(meta).mockResolvedValueOnce('{}');
    expect((await publishCoupangBoard(latest, gh)).status).toBe('published');
    const document = JSON.parse(Buffer.from(JSON.parse(gh.mock.calls[3][1]).content, 'base64').toString());
    expect(document.products[0]).toMatchObject({ searchVolume: 1300, documentCount: 200, measuredAt: observed.measuredAt });
  });
});
