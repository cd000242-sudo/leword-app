import { isAffiliatePublishingEnabled, runAffiliateGh, type AffiliatePublicationResult } from './affiliate-publisher';
import { readOperatorCoupangKeys, type OperatorCoupangKeys } from './affiliate-operator-keys';
import { fetchCoupangGoldbox, simplifyTitleForCoupangSearch } from '../utils/coupang-partners';
import { EnvironmentManager } from '../utils/environment-manager';

const HOUR = 3600000;
const ENDPOINT = 'repos/cd000242-sudo/naver/contents/spa/public/data/coupang-affiliate-board.json';
const api = ['api', '--hostname', 'github.com'];
const text = (v: unknown, max = 240) => typeof v === 'string' ? v.trim().slice(0, max) : '';
const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;

function canonical(v: unknown) {
  try {
    const u = new URL(String(v));
    if (u.protocol !== 'https:' || u.username || u.password || u.port || !/^(?:(?:www|m)\.)?coupang\.com$/.test(u.hostname)) return '';
    const id = /^\/(?:vp|vm)\/products\/(\d+)\/?$/.exec(u.pathname)?.[1];
    if (!id) return '';
    const out = new URL('https://www.coupang.com/vp/products/' + id);
    for (const key of ['itemId', 'vendorItemId']) {
      const variant = u.searchParams.get(key);
      if (variant && /^\d+$/.test(variant)) out.searchParams.set(key, variant);
    }
    return out.href;
  } catch { return ''; }
}

function image(v: unknown) {
  try {
    const u = new URL(String(v));
    if (u.protocol !== 'https:' || u.username || u.password || u.port ||
        !/(^|\.)coupangcdn\.com$/.test(u.hostname) && u.hostname !== 'ads-partners.coupang.com') return '';
    return u.origin + u.pathname;
  } catch { return ''; }
}

/** Allowlist only product observations. Affiliate redirects, operator identity and credentials never enter the document. */
export function projectCoupangBoard(rows: unknown, now = Date.now()) {
  const products = [];
  const seen = new Set<string>();
  for (const r of (Array.isArray(rows) ? rows : []).slice(0, 300)) {
    if (!r || typeof r !== 'object') continue;
    const url = canonical(r.rawUrl) || canonical(r.url);
    const measuredAt = Date.parse(r.measuredAt);
    const name = text(r.name), keyword = text(r.keyword);
    if (!url || seen.has(url) || !name || !keyword || !Number.isFinite(measuredAt) ||
        measuredAt > now || now - measuredAt > 48 * HOUR) continue;
    const serp = r.serpTop;
    const serpTop = serp && [serp.sampled, serp.exact, serp.partial].every(n => Number.isSafeInteger(n) && n >= 0)
      && serp.exact + serp.partial <= serp.sampled ? { sampled: serp.sampled, exact: serp.exact, partial: serp.partial } : null;
    seen.add(url);
    products.push({ name, keyword, rawUrl: url, url, image: image(r.image), source: text(r.source, 70),
      measuredAt: new Date(measuredAt).toISOString(), price: number(r.price), wasPrice: number(r.wasPrice),
      discountPercent: number(r.discountPercent), rocket: r.rocket === true, goldboxRank: number(r.goldboxRank) ?? 0,
      bestRank: number(r.bestRank), needKeyword: text(r.needKeyword) || null, needVolume: number(r.needVolume),
      searchVolume: number(r.searchVolume), documentCount: number(r.documentCount), serpTop });
    if (products.length >= 80) break;
  }
  return { collectedAt: products.length ? new Date(Math.max(...products.map(p => Date.parse(p.measuredAt)))).toISOString() : null, products };
}

export async function collectOperatorCoupangBoard(keys: OperatorCoupangKeys) {
  const cfg = EnvironmentManager.getInstance().getConfig();
  const workerKeys = { coupangAccessKey: keys.accessKey, coupangSecretKey: keys.secretKey,
    searchAdLicense: cfg.naverSearchAdAccessLicense, searchAdSecret: cfg.naverSearchAdSecretKey, searchAdCustomer: cfg.naverSearchAdCustomerId,
    openApiId: cfg.naverClientId, openApiSecret: cfg.naverClientSecret, apihubKeyId: cfg.naverApiHubKeyId, apihubKey: cfg.naverApiHubKey };
  try {
    const response = await fetch('https://leword-keyword-api.leword.workers.dev/', {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'error',
      body: JSON.stringify({ action: 'keyword-coupang-board', keys: workerKeys }), signal: AbortSignal.timeout(65000),
    });
    if (response.ok) {
      const data: any = await response.json();
      const board = projectCoupangBoard(data?.products);
      if (data?.ok === true && !data.needsKeys && board.products.length) return board;
    }
  } catch { /* The native signed feed still supplies observed products without search measurements. */ }
  const observed = await fetchCoupangGoldbox(keys, { limit: 50, fresh: true });
  const measuredAt = new Date().toISOString();
  return projectCoupangBoard(observed.filter(p => Number.isSafeInteger(p.productId) && p.productId > 0).map(p => ({
    name: p.productName, keyword: simplifyTitleForCoupangSearch(p.productName) || p.productName,
    rawUrl: 'https://www.coupang.com/vp/products/' + p.productId, image: p.productImage,
    price: p.productPrice, source: '골드박스 특가', goldboxRank: p.rank, rocket: p.isRocket, measuredAt,
  })));
}

export async function publishCoupangBoard(board: ReturnType<typeof projectCoupangBoard>, gh = runAffiliateGh): Promise<AffiliatePublicationResult> {
  if (!board.products.length || !board.collectedAt) return { status: 'skipped', reason: 'no_products' };
  for (let attempt = 0; attempt < 2; attempt++) {
    let sha: string | undefined;
    let products = board.products;
    try {
      const meta = JSON.parse(await gh([...api, ENDPOINT + '?ref=main']));
      if (!/^[a-f\d]{40}$/.test(meta.sha) || meta.encoding !== 'base64' || !meta.content) throw Error('invalid_remote');
      const old = JSON.parse(Buffer.from(meta.content, 'base64').toString('utf8'));
      if (!Array.isArray(old.products) || !Number.isFinite(Date.parse(old.collectedAt))) throw Error('invalid_remote');
      if (Date.parse(old.collectedAt) >= Date.parse(board.collectedAt)) return { status: 'skipped', reason: 'already_published' };
      // Keep still-recent search measurements if this cycle only fetched the direct product feed.
      // Each retained row keeps its own timestamp and matching price, query and competition.
      const measured = (r: typeof products[number]) => r.searchVolume !== null && r.documentCount !== null;
      const measuredUrls = new Set(board.products.filter(measured).map(r => r.url));
      const prior = projectCoupangBoard(old.products).products.filter(r => measured(r) && !measuredUrls.has(r.url));
      const retained = new Set(prior.map(r => r.url));
      products = [...board.products.filter(measured), ...prior, ...board.products.filter(r => !measured(r) && !retained.has(r.url))].slice(0, 80);
      sha = meta.sha;
    } catch (error) { if ((error as any)?.status !== 404) throw error; }
    try {
      await gh([...api, '--method', 'PUT', ENDPOINT, '--input', '-'], JSON.stringify({
        branch: 'main', sha, message: 'chore(data): refresh public Coupang products',
        content: Buffer.from(JSON.stringify({ collectedAt: board.collectedAt, products })).toString('base64'),
      }));
      return { status: 'published', reason: 'published' };
    } catch (error) {
      if (attempt === 0 && [409, 422].includes((error as any)?.status)) continue;
      throw error;
    }
  }
  return { status: 'failed', reason: 'publication_failed' };
}

let running: Promise<AffiliatePublicationResult> | undefined;
let nextAttempt = 0;

export async function refreshOperatorCoupangBoard(userData: string, { force = false } = {}): Promise<AffiliatePublicationResult> {
  if (!isAffiliatePublishingEnabled(userData)) return { status: 'skipped', reason: 'disabled' };
  if (running) {
    if (!force) return running;
    await running;
    return refreshOperatorCoupangBoard(userData, { force: true });
  }
  if (!force && Date.now() < nextAttempt) return { status: 'skipped', reason: 'not_due' };
  const keys = readOperatorCoupangKeys(userData);
  if (!keys) return { status: 'skipped', reason: 'missing_keys' };
  running = (async () => {
    try {
      const board = await collectOperatorCoupangBoard(keys);
      const result = await publishCoupangBoard(board);
      nextAttempt = Date.now() + (result.status === 'published' || result.reason === 'already_published' ? 6 * HOUR : 15 * 60000);
      return result;
    } catch {
      nextAttempt = Date.now() + 15 * 60000;
      return { status: 'failed' as const, reason: 'collection_or_publication_failed' };
    } finally { running = undefined; }
  })();
  return running;
}
