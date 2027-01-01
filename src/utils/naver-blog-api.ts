/**
 * 네이버 블로그 API 유틸리티
 * 블로그 문서 수 조회 등 블로그 관련 API 기능
 * 🔥 다중 소스를 통한 정확한 문서수 조회
 */

import { EnvironmentManager } from './environment-manager';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isApiHubConfigured, isApiHubResponse, naverApiFetch } from './naver-api-hub';
import { ApiHubQuotaExhaustedError } from './naver-api-hub-pool';
import { normalizeCredentialPart, parseJsonOrPairPool, splitCredentialPool } from './credential-pool-parse';
import { ledgerCount } from './document-count-ledger';
import { isTotalCapped, searchLimitsApply } from './naver-search-limits';

const NAVER_BLOG_OPENAPI_RATE_LIMIT_BACKOFF_MS = 2_500;
const NAVER_BLOG_OPENAPI_MIN_REQUEST_INTERVAL_MS = 250;
export const NAVER_BLOG_OPENAPI_DEFAULT_TIMEOUT_MS = 8_000;
export const NAVER_BLOG_OPENAPI_MAX_TIMEOUT_MS = 15_000;
const NAVER_BLOG_DOCUMENT_COUNT_CACHE_WRITE_DEBOUNCE_MS = 500;
const NAVER_BLOG_OPENAPI_STATE_SCHEMA = 1;
const NAVER_BLOG_OPENAPI_QUOTA_STATE_MAX_BYTES = 1024 * 1024;
const NAVER_BLOG_OPENAPI_QUOTA_MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
const NAVER_BLOG_OPENAPI_QUOTA_LOCK_WAIT_MS = Math.max(
  100,
  Number(process.env['LEWORD_NAVER_OPENAPI_QUOTA_LOCK_WAIT_MS']) || 10_000,
);
const NAVER_BLOG_OPENAPI_QUOTA_LOCK_RETRY_MS = 5;
const NAVER_BLOG_DOCUMENT_COUNT_CACHE_SCHEMA = 1;
export const NAVER_BLOG_DOCUMENT_COUNT_CACHE_TTL_MS = 15 * 60 * 1000;
const NAVER_BLOG_DOCUMENT_COUNT_MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
let legacyNaverBlogOpenApiQuotaBlockedUntil = 0;
let naverBlogOpenApiRotationCursor = 0;
let quotaStateLoaded = false;
let quotaStateDirty = false;
let naverBlogOpenApiNextAllowedAtMs = 0;
const naverBlogOpenApiQuotaBlockedUntilByKey = new Map<string, number>();
let documentCountCacheLoaded = false;
let documentCountCacheDirty = false;
let documentCountCacheWriteTimer: NodeJS.Timeout | null = null;
let documentCountCacheBeforeExitHooked = false;
let naverBlogOpenApiRequestQueue: Promise<void> = Promise.resolve();
let naverBlogOpenApiLastRequestAtMs = 0;
const naverBlogOpenApiQuotaLockWaitBuffer = new Int32Array(new SharedArrayBuffer(4));
const naverBlogDocumentCountInFlight = new Map<string, Promise<number | null>>();
const naverBlogDocumentCountCache = new Map<string, {
  total: number;
  measuredAtMs: number;
}>();

export interface NaverBlogOpenApiCredential {
  clientId: string;
  clientSecret: string;
  label: string;
}

interface NaverBlogOpenApiFallbackConfig {
  clientId?: string;
  clientSecret?: string;
  env?: Record<string, string | undefined>;
}

export function isNaverBlogOpenApiQuotaBlocked(
  fallback?: NaverBlogOpenApiFallbackConfig,
  nowMs = Date.now(),
): boolean {
  loadNaverBlogOpenApiQuotaState();
  if (nowMs < legacyNaverBlogOpenApiQuotaBlockedUntil) return true;
  const credentials = getNaverBlogOpenApiCredentials(fallback);
  if (credentials.length === 0) return false;
  return !credentials.some((credential) => !isCredentialQuotaBlocked(credential, nowMs));
}

export function getNaverBlogOpenApiQuotaBlockedUntil(
  fallback?: NaverBlogOpenApiFallbackConfig,
  nowMs = Date.now(),
): number | null {
  loadNaverBlogOpenApiQuotaState();
  const credentials = getNaverBlogOpenApiCredentials(fallback);
  const candidateUntilValues = credentials
    .map((credential) => naverBlogOpenApiQuotaBlockedUntilByKey.get(credentialStateKey(credential)) || 0)
    .filter((until) => until > nowMs);
  const legacyUntil = legacyNaverBlogOpenApiQuotaBlockedUntil > nowMs
    ? legacyNaverBlogOpenApiQuotaBlockedUntil
    : 0;
  const values = [
    legacyUntil,
    ...(credentials.length > 0 && candidateUntilValues.length === credentials.length ? candidateUntilValues : []),
  ].filter((until) => until > nowMs);
  return values.length > 0 ? Math.max(...values) : null;
}

export function markNaverBlogOpenApiQuotaBlocked(
  credential?: NaverBlogOpenApiCredential | null,
  nowMs = Date.now(),
): void {
  loadNaverBlogOpenApiQuotaState();
  const blockedUntil = quotaBlockedUntilMs(nowMs);
  if (credential) {
    const key = credentialStateKey(credential);
    const until = Math.max(
      naverBlogOpenApiQuotaBlockedUntilByKey.get(key) || 0,
      blockedUntil,
    );
    naverBlogOpenApiQuotaBlockedUntilByKey.set(key, until);
  } else {
    legacyNaverBlogOpenApiQuotaBlockedUntil = Math.max(
      legacyNaverBlogOpenApiQuotaBlockedUntil,
      blockedUntil,
    );
  }
  quotaStateDirty = true;
  saveNaverBlogOpenApiQuotaState();
}

function quotaBlockedUntilMs(nowMs: number): number {
  const kst = new Date(nowMs + 9 * 60 * 60 * 1000);
  return Date.UTC(
    kst.getUTCFullYear(),
    kst.getUTCMonth(),
    kst.getUTCDate() + 1,
  ) - 9 * 60 * 60 * 1000;
}

export function selectNaverBlogOpenApiCredential(
  fallback?: NaverBlogOpenApiFallbackConfig,
  nowMs = Date.now(),
): NaverBlogOpenApiCredential | null {
  loadNaverBlogOpenApiQuotaState();
  if (nowMs < legacyNaverBlogOpenApiQuotaBlockedUntil) return null;
  const credentials = getNaverBlogOpenApiCredentials(fallback);
  if (credentials.length === 0) return null;

  for (let offset = 0; offset < credentials.length; offset++) {
    const index = (naverBlogOpenApiRotationCursor + offset) % credentials.length;
    const credential = credentials[index];
    if (isCredentialQuotaBlocked(credential, nowMs)) continue;
    naverBlogOpenApiRotationCursor = (index + 1) % credentials.length;
    return credential;
  }
  return null;
}

export function getNaverBlogOpenApiCredentials(
  fallback?: NaverBlogOpenApiFallbackConfig,
): NaverBlogOpenApiCredential[] {
  const env = fallback?.env || process.env;
  const candidates = [
    ...parseJsonOrPairPool(env['NAVER_OPENAPI_KEY_POOL'] || ''),
    ...parseJsonOrPairPool(env['NAVER_CLIENT_KEY_POOL'] || ''),
    ...zipCredentialPool(
      env['NAVER_CLIENT_ID_POOL'] || '',
      env['NAVER_CLIENT_SECRET_POOL'] || '',
      'env-pool',
    ),
  ];
  const singleClientId = normalizeCredentialPart(fallback?.clientId)
    || normalizeCredentialPart(env['NAVER_CLIENT_ID']);
  const singleClientSecret = normalizeCredentialPart(fallback?.clientSecret)
    || normalizeCredentialPart(env['NAVER_CLIENT_SECRET']);
  if (singleClientId && singleClientSecret) {
    candidates.push({
      clientId: singleClientId,
      clientSecret: singleClientSecret,
      label: 'primary',
    });
  }

  const seen = new Set<string>();
  const out: NaverBlogOpenApiCredential[] = [];
  for (const credential of candidates) {
    const clientId = normalizeCredentialPart(credential.clientId);
    const clientSecret = normalizeCredentialPart(credential.clientSecret);
    if (!clientId || !clientSecret) continue;
    const key = `${clientId}\n${clientSecret}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      clientId,
      clientSecret,
      label: credential.label || `key-${out.length + 1}`,
    });
  }
  // From 2027-01-25 NAVER restricts the use of several client IDs to get around the daily limit: the owner's own key only.
  if (searchLimitsApply() && out.length > 1) return [out.find((item) => item.clientId === singleClientId) ?? out[0]];
  return out;
}

function zipCredentialPool(
  clientIds: string,
  clientSecrets: string,
  labelPrefix: string,
): NaverBlogOpenApiCredential[] {
  const ids = splitCredentialPool(clientIds);
  const secrets = splitCredentialPool(clientSecrets);
  const count = Math.min(ids.length, secrets.length);
  return Array.from({ length: count }, (_, index) => ({
    clientId: ids[index],
    clientSecret: secrets[index],
    label: `${labelPrefix}-${index + 1}`,
  }));
}

function credentialStateKey(credential: NaverBlogOpenApiCredential): string {
  return crypto
    .createHash('sha256')
    .update(`${credential.clientId}\n${credential.clientSecret}`)
    .digest('hex');
}

function isCredentialQuotaBlocked(credential: NaverBlogOpenApiCredential, nowMs: number): boolean {
  const until = naverBlogOpenApiQuotaBlockedUntilByKey.get(credentialStateKey(credential)) || 0;
  return nowMs < until;
}

function quotaStateFile(): string {
  const explicit = process.env['LEWORD_NAVER_OPENAPI_QUOTA_STATE_FILE'];
  if (explicit) return explicit;
  const dataDir = process.env['LEWORD_SERVER_USER_DATA']
    || process.env['LEWORD_MOBILE_DATA_DIR']
    || process.env['LEWORD_MOBILE_CACHE_DIR']
    || (fs.existsSync('/data') ? '/data' : '')
    || path.join(os.tmpdir(), 'leword');
  return path.join(dataDir, 'naver-openapi-quota-state.json');
}

interface NaverBlogOpenApiQuotaDiskState {
  legacyBlockedUntil: number;
  blockedUntilByKey: Record<string, number>;
}

function lstatQuotaPath(filePath: string): fs.Stats | null {
  try {
    return fs.lstatSync(filePath);
  } catch (error: any) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function assertSafeQuotaPathComponents(filePath: string): void {
  const resolved = path.resolve(filePath);
  const parent = path.dirname(resolved);
  let current = parent;
  while (true) {
    const stat = lstatQuotaPath(current);
    if (stat) {
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error(`unsafe Naver OpenAPI quota directory: ${current}`);
      }
      return;
    }
    const next = path.dirname(current);
    if (next === current) throw new Error(`Naver OpenAPI quota directory is unavailable: ${parent}`);
    current = next;
  }
}

function ensureSafeQuotaDirectory(filePath: string): void {
  assertSafeQuotaPathComponents(filePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  assertSafeQuotaPathComponents(filePath);
}

function assertSafeQuotaStateFile(filePath: string): fs.Stats | null {
  assertSafeQuotaPathComponents(filePath);
  const stat = lstatQuotaPath(filePath);
  if (!stat) return null;
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`unsafe Naver OpenAPI quota state file: ${filePath}`);
  }
  if (stat.size > NAVER_BLOG_OPENAPI_QUOTA_STATE_MAX_BYTES) {
    throw new Error(`Naver OpenAPI quota state exceeds size limit: ${filePath}`);
  }
  return stat;
}

function parseQuotaTimestamp(value: unknown, label: string): number {
  const timestamp = Number(value || 0);
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw new Error(`invalid ${label} in Naver OpenAPI quota state`);
  }
  return timestamp;
}

function readNaverBlogOpenApiQuotaStateFromDisk(nowMs: number): NaverBlogOpenApiQuotaDiskState {
  const file = quotaStateFile();
  if (!assertSafeQuotaStateFile(file)) {
    return { legacyBlockedUntil: 0, blockedUntilByKey: {} };
  }
  const body = fs.readFileSync(file);
  if (body.length > NAVER_BLOG_OPENAPI_QUOTA_STATE_MAX_BYTES) {
    throw new Error(`Naver OpenAPI quota state changed while reading: ${file}`);
  }
  let parsed: any;
  try {
    parsed = JSON.parse(body.toString('utf8'));
  } catch {
    throw new Error(`invalid Naver OpenAPI quota state JSON: ${file}`);
  }
  if (parsed?.schemaVersion !== NAVER_BLOG_OPENAPI_STATE_SCHEMA) {
    throw new Error(`unsupported Naver OpenAPI quota state schema: ${file}`);
  }
  const savedAtMs = Date.parse(String(parsed.savedAt || ''));
  if (!Number.isFinite(savedAtMs) || savedAtMs <= 0) {
    throw new Error(`invalid Naver OpenAPI quota state timestamp: ${file}`);
  }
  if (savedAtMs > nowMs + NAVER_BLOG_OPENAPI_QUOTA_MAX_FUTURE_SKEW_MS) {
    throw new Error(`future Naver OpenAPI quota state timestamp: ${file}`);
  }
  // Daily-quota blocks stay durable until their explicit KST-midnight expiry.
  // `savedAt` is observability metadata only; using its age as a TTL would
  // silently reopen an exhausted credential after a process restart.
  if (!parsed.blockedUntilByKey
    || typeof parsed.blockedUntilByKey !== 'object'
    || Array.isArray(parsed.blockedUntilByKey)) {
    throw new Error(`invalid Naver OpenAPI quota credential map: ${file}`);
  }
  const blockedUntilByKey: Record<string, number> = {};
  for (const [key, value] of Object.entries(parsed.blockedUntilByKey)) {
    if (!key) throw new Error(`empty credential key in Naver OpenAPI quota state: ${file}`);
    const until = parseQuotaTimestamp(value, `credential ${key}`);
    if (until > nowMs) blockedUntilByKey[key] = until;
  }
  const legacyBlockedUntil = parseQuotaTimestamp(
    parsed.legacyBlockedUntil,
    'legacy cooldown',
  );
  return {
    legacyBlockedUntil: legacyBlockedUntil > nowMs ? legacyBlockedUntil : 0,
    blockedUntilByKey,
  };
}

function mergeNaverBlogOpenApiQuotaState(
  incoming: NaverBlogOpenApiQuotaDiskState,
  nowMs: number,
): void {
  legacyNaverBlogOpenApiQuotaBlockedUntil = Math.max(
    legacyNaverBlogOpenApiQuotaBlockedUntil > nowMs
      ? legacyNaverBlogOpenApiQuotaBlockedUntil
      : 0,
    incoming.legacyBlockedUntil,
  );
  for (const [key, until] of [...naverBlogOpenApiQuotaBlockedUntilByKey.entries()]) {
    if (until <= nowMs) naverBlogOpenApiQuotaBlockedUntilByKey.delete(key);
  }
  for (const [key, until] of Object.entries(incoming.blockedUntilByKey)) {
    naverBlogOpenApiQuotaBlockedUntilByKey.set(
      key,
      Math.max(naverBlogOpenApiQuotaBlockedUntilByKey.get(key) || 0, until),
    );
  }
}

function sleepForQuotaLock(ms: number): void {
  Atomics.wait(naverBlogOpenApiQuotaLockWaitBuffer, 0, 0, ms);
}

function withNaverBlogOpenApiQuotaFileLock<T>(action: () => T): T {
  const file = quotaStateFile();
  ensureSafeQuotaDirectory(file);
  const lockFile = `${file}.lock`;
  const startedAt = Date.now();
  let descriptor: number | null = null;
  while (descriptor === null) {
    try {
      descriptor = fs.openSync(lockFile, 'wx', 0o600);
    } catch (error: any) {
      // Windows answers EPERM, not EEXIST, while another process is deleting the lock (searchad-quota-governor.ts does the same).
      if (!['EEXIST', 'EPERM', 'EBUSY', 'EACCES'].includes(String(error?.code))) throw error;
      // The other writer may start deleting its lock after open returned EEXIST.
      // Never take ownership here. Retry the exclusive open within the same deadline.
      let lockStat: fs.Stats | null = null;
      if (error.code === 'EEXIST') {
        try {
          lockStat = lstatQuotaPath(lockFile);
        } catch (statError: any) {
          if (!['EPERM', 'EACCES', 'EBUSY'].includes(String(statError?.code))) throw statError;
        }
      }
      if (lockStat?.isSymbolicLink() || (lockStat && !lockStat.isFile())) {
        throw new Error(`unsafe Naver OpenAPI quota lock file: ${lockFile}`);
      }
      if (Date.now() - startedAt >= NAVER_BLOG_OPENAPI_QUOTA_LOCK_WAIT_MS) {
        throw new Error('Naver OpenAPI quota lock timeout');
      }
      sleepForQuotaLock(NAVER_BLOG_OPENAPI_QUOTA_LOCK_RETRY_MS);
    }
  }
  try {
    return action();
  } finally {
    try { fs.closeSync(descriptor); } catch { /* already closed */ }
    try { fs.unlinkSync(lockFile); } catch { /* a retained lock forces later calls to time out closed */ }
  }
}

function replaceQuotaStateAtomically(file: string, body: string): void {
  ensureSafeQuotaDirectory(file);
  assertSafeQuotaStateFile(file);
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`;
  let descriptor: number | null = null;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(descriptor, body, 'utf8');
    fs.fsyncSync(descriptor);
  } finally {
    if (descriptor !== null) fs.closeSync(descriptor);
  }
  try {
    fs.renameSync(temporary, file);
    if (process.platform !== 'win32') {
      const directoryDescriptor = fs.openSync(path.dirname(file), 'r');
      try { fs.fsyncSync(directoryDescriptor); } finally { fs.closeSync(directoryDescriptor); }
    }
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch { /* preserve the original failure */ }
    throw error;
  }
}

function loadNaverBlogOpenApiQuotaState(nowMs = Date.now()): void {
  mergeNaverBlogOpenApiQuotaState(readNaverBlogOpenApiQuotaStateFromDisk(nowMs), nowMs);
  quotaStateLoaded = true;
}

function saveNaverBlogOpenApiQuotaState(): void {
  if (!quotaStateDirty || !quotaStateLoaded) return;
  const file = quotaStateFile();
  withNaverBlogOpenApiQuotaFileLock(() => {
    const nowMs = Date.now();
    // The lock protects a fresh read-merge-write transaction across API and
    // worker processes. Max/union semantics can only extend cooldowns.
    mergeNaverBlogOpenApiQuotaState(readNaverBlogOpenApiQuotaStateFromDisk(nowMs), nowMs);
    const blockedUntilByKey: Record<string, number> = {};
    for (const [key, until] of naverBlogOpenApiQuotaBlockedUntilByKey.entries()) {
      if (until > nowMs) blockedUntilByKey[key] = until;
    }
    replaceQuotaStateAtomically(file, JSON.stringify({
      schemaVersion: NAVER_BLOG_OPENAPI_STATE_SCHEMA,
      savedAt: new Date(nowMs).toISOString(),
      legacyBlockedUntil: legacyNaverBlogOpenApiQuotaBlockedUntil > nowMs
        ? legacyNaverBlogOpenApiQuotaBlockedUntil
        : 0,
      blockedUntilByKey,
    }, null, 2));
  });
  quotaStateDirty = false;
}

export function isNaverBlogOpenApiQuotaExceededText(text: string): boolean {
  const clean = String(text || '');
  if (isNaverBlogOpenApiRateLimitedText(clean)) return false;
  return /quota exceeded|daily quota|query quota|쿼리 한도|일일 한도|count\/quota|errorCode["']?\s*:\s*["']?010/i.test(clean);
}

export function isNaverBlogOpenApiRateLimitedText(text: string): boolean {
  return /Rate limit exceeded|속도 제한|too many requests|errorCode["']?\s*:\s*["']?012/i.test(String(text || ''));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

async function waitForNaverBlogOpenApiRateLimit(nowMs = Date.now()): Promise<void> {
  const waitMs = naverBlogOpenApiNextAllowedAtMs - nowMs;
  if (waitMs > 0) await sleep(waitMs);
}

function markNaverBlogOpenApiRateLimited(nowMs = Date.now()): void {
  naverBlogOpenApiNextAllowedAtMs = Math.max(
    naverBlogOpenApiNextAllowedAtMs,
    nowMs + NAVER_BLOG_OPENAPI_RATE_LIMIT_BACKOFF_MS,
  );
}

async function runInNaverBlogOpenApiRequestSlot<T>(operation: () => Promise<T>): Promise<T> {
  const previous = naverBlogOpenApiRequestQueue;
  let release!: () => void;
  naverBlogOpenApiRequestQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous.catch(() => undefined);
  try {
    const nowMs = Date.now();
    const slotAtMs = Math.max(
      naverBlogOpenApiNextAllowedAtMs,
      naverBlogOpenApiLastRequestAtMs + NAVER_BLOG_OPENAPI_MIN_REQUEST_INTERVAL_MS,
    );
    if (slotAtMs > nowMs) await sleep(slotAtMs - nowMs);
    await waitForNaverBlogOpenApiRateLimit();
    naverBlogOpenApiLastRequestAtMs = Date.now();
    return await operation();
  } finally {
    release();
  }
}

/**
 * Normalize a user-entered keyword for the product-wide broad Blog OpenAPI
 * count. Quotation marks are Naver exact-phrase operators, so carrying them
 * into a request while labelling the result `broad` corrupts provenance.
 */
export function normalizeNaverBlogBroadQuery(keyword: unknown): string {
  return String(keyword || '')
    .normalize('NFKC')
    .replace(/["“”„‟«»＂]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Stable identity for one exact normalized broad Blog OpenAPI query. */
export function naverBlogDocumentCountQueryKey(keyword: unknown): string {
  return normalizeNaverBlogBroadQuery(keyword).normalize('NFKC').toLowerCase();
}

function hasNaverExactPhraseOperator(keyword: unknown): boolean {
  return /["“”„‟«»＂]/u.test(String(keyword || ''));
}

function documentCountCacheKey(keyword: string): string {
  return normalizeNaverBlogBroadQuery(keyword).toLowerCase();
}

function isReusableDocumentCountTimestamp(measuredAtMs: number, nowMs: number): boolean {
  if (!Number.isFinite(measuredAtMs)) return false;
  const ageMs = nowMs - measuredAtMs;
  return ageMs >= -NAVER_BLOG_DOCUMENT_COUNT_MAX_FUTURE_SKEW_MS
    && ageMs <= NAVER_BLOG_DOCUMENT_COUNT_CACHE_TTL_MS;
}

function documentCountCacheFile(): string {
  const explicit = process.env['LEWORD_NAVER_DOCUMENT_COUNT_CACHE_FILE'];
  if (explicit) return explicit;
  const dataDir = process.env['LEWORD_SERVER_USER_DATA']
    || process.env['LEWORD_MOBILE_DATA_DIR']
    || process.env['LEWORD_MOBILE_CACHE_DIR']
    || (fs.existsSync('/data') ? '/data' : '')
    || path.join(os.tmpdir(), 'leword');
  return path.join(dataDir, 'naver-document-count-cache.json');
}

function loadNaverBlogDocumentCountCache(): void {
  if (documentCountCacheLoaded) return;
  documentCountCacheLoaded = true;
  const file = documentCountCacheFile();
  try {
    if (!fs.existsSync(file)) return;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed?.schemaVersion !== NAVER_BLOG_DOCUMENT_COUNT_CACHE_SCHEMA) return;
    const nowMs = Date.now();
    for (const entry of parsed.entries || []) {
      // Cache schema v1 predates the broad-only client boundary and may contain
      // quote-bearing exact queries. Normalizing those legacy keys here would
      // silently relabel an exact total as the canonical broad total.
      if (hasNaverExactPhraseOperator(entry?.keyword)) continue;
      const key = documentCountCacheKey(entry?.keyword);
      const total = Number(entry?.total);
      const measuredAtMs = Number(entry?.measuredAtMs || Date.parse(entry?.measuredAt || ''));
      if (!key || !Number.isFinite(total) || total < 0 || !Number.isFinite(measuredAtMs)) continue;
      if (!isReusableDocumentCountTimestamp(measuredAtMs, nowMs)) continue;
      naverBlogDocumentCountCache.set(key, { total, measuredAtMs });
    }
  } catch {
    naverBlogDocumentCountCache.clear();
  }
}

function saveNaverBlogDocumentCountCache(): void {
  if (!documentCountCacheDirty) return;
  documentCountCacheDirty = false;
  const file = documentCountCacheFile();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const nowMs = Date.now();
    const entries = [...naverBlogDocumentCountCache.entries()]
      .filter(([, entry]) => isReusableDocumentCountTimestamp(entry.measuredAtMs, nowMs))
      .map(([keyword, entry]) => ({
        keyword,
        total: entry.total,
        measuredAtMs: entry.measuredAtMs,
        measuredAt: new Date(entry.measuredAtMs).toISOString(),
      }));
    fs.writeFileSync(file, JSON.stringify({
      schemaVersion: NAVER_BLOG_DOCUMENT_COUNT_CACHE_SCHEMA,
      savedAt: new Date(nowMs).toISOString(),
      ttlMs: NAVER_BLOG_DOCUMENT_COUNT_CACHE_TTL_MS,
      entries,
    }, null, 2), 'utf8');
  } catch {
    // Document count cache is a quota optimization only.
  }
}

function scheduleNaverBlogDocumentCountCacheSave(): void {
  if (documentCountCacheWriteTimer) return;
  documentCountCacheWriteTimer = setTimeout(() => {
    documentCountCacheWriteTimer = null;
    saveNaverBlogDocumentCountCache();
  }, NAVER_BLOG_DOCUMENT_COUNT_CACHE_WRITE_DEBOUNCE_MS);
  documentCountCacheWriteTimer.unref?.();
  if (!documentCountCacheBeforeExitHooked) {
    documentCountCacheBeforeExitHooked = true;
    process.once('beforeExit', () => {
      if (documentCountCacheWriteTimer) {
        clearTimeout(documentCountCacheWriteTimer);
        documentCountCacheWriteTimer = null;
      }
      saveNaverBlogDocumentCountCache();
    });
  }
}

function getCachedNaverBlogDocumentCountMeasurement(
  keyword: string,
  nowMs = Date.now(),
): { total: number; measuredAtMs: number } | null {
  const kept = ledgerCount(keyword, nowMs);
  if (kept) return { total: kept.total, measuredAtMs: kept.measuredAtMs };
  loadNaverBlogDocumentCountCache();
  const key = documentCountCacheKey(keyword);
  const cached = key ? naverBlogDocumentCountCache.get(key) : undefined;
  if (!cached || isTotalCapped(cached.total, nowMs)) return null;
  if (!isReusableDocumentCountTimestamp(cached.measuredAtMs, nowMs)) {
    naverBlogDocumentCountCache.delete(key);
    documentCountCacheDirty = true;
    scheduleNaverBlogDocumentCountCacheSave();
    return null;
  }
  return { total: cached.total, measuredAtMs: cached.measuredAtMs };
}

function getCachedNaverBlogDocumentCount(keyword: string, nowMs = Date.now()): number | null {
  return getCachedNaverBlogDocumentCountMeasurement(keyword, nowMs)?.total ?? null;
}

/**
 * Read-only cache hint for quota-aware candidate ordering. Callers must never
 * treat this value as publication evidence; the normal measurement path still
 * owns provenance and freshness checks.
 */
export function peekCachedNaverBlogDocumentCount(
  keyword: string,
  nowMs = Date.now(),
): number | null {
  return getCachedNaverBlogDocumentCount(keyword, nowMs);
}

/**
 * Read-only provenance for the canonical Blog OpenAPI total. This lets every
 * product carry the original measurement timestamp instead of refreshing a
 * stale number merely by copying it into a new result row.
 */
export function peekCachedNaverBlogDocumentCountMeasurement(
  keyword: string,
  nowMs = Date.now(),
): { total: number; measuredAtMs: number; measuredAt: string } | null {
  const cached = getCachedNaverBlogDocumentCountMeasurement(keyword, nowMs);
  if (!cached) return null;
  return {
    ...cached,
    measuredAt: new Date(cached.measuredAtMs).toISOString(),
  };
}

/**
 * From 2027-01-25 a count of 200 or more can only come from the ledger, so it is read before any call, forceFresh included.
 * A number = the ledger's count, null = NAVER already said "200 or more", undefined = worth asking.
 */
function bigCountWithoutCall(query: string): number | null | undefined {
  return ledgerCount(query)?.total ?? (isDocumentCountCapped(query) ? null : undefined);
}

/** The day the count now in use was really measured: the ledger's day for a big word after 2027-01-25, otherwise this moment. */
export function documentCountMeasuredAt(keyword: string, nowMs = Date.now()): string {
  return peekCachedNaverBlogDocumentCountMeasurement(keyword, nowMs)?.measuredAt ?? new Date(nowMs).toISOString();
}

function setCachedNaverBlogDocumentCount(keyword: string, total: number, nowMs = Date.now()): void {
  const key = documentCountCacheKey(keyword);
  if (!key || !Number.isFinite(total) || total < 0) return;
  loadNaverBlogDocumentCountCache();
  naverBlogDocumentCountCache.set(key, { total, measuredAtMs: nowMs });
  documentCountCacheDirty = true;
  scheduleNaverBlogDocumentCountCacheSave();
}

/** Words whose answer was "200 or more" today: asking again costs a call and says the same. */
const cappedUntilByKey = new Map<string, number>();
const CAPPED_KEEP_MS = 24 * 60 * 60 * 1000;

/** True when NAVER said "200 or more" and no real count is on file. The screen shows "200개 이상", never a number. */
export function isDocumentCountCapped(keyword: string, nowMs = Date.now()): boolean {
  return (cappedUntilByKey.get(documentCountCacheKey(keyword)) ?? 0) > nowMs;
}

/**
 * 네이버 블로그 검색 API를 통해 키워드의 문서 수를 조회합니다.
 * 🔥 네이버 개발자 API만 사용 (가장 정확!)
 * @param keyword 검색할 키워드
 * @returns 블로그 문서 수
 */
/**
 * 방금 문서수를 잴 때 함께 받은 상위 제목.
 *
 * 문서수 조회는 이제 display=10 으로 부르므로 제목이 딸려 온다(쿼터는 같다).
 * 그걸 버리지 않고 여기 잠깐 담아 둔다 — 후보 단계가 Bright Data 를 태우기 전에
 * "이미 누가 정면으로 썼는가" 를 무료로 세는 데 쓴다.
 *
 * 캐시가 아니다. 문서수가 캐시에서 나오면 요청을 안 하므로 제목도 없다.
 * 그때는 '못 쟀음'으로 다뤄야 한다 — 없는 것과 못 본 것을 섞지 않는다.
 */
const recentBlogTitles = new Map<string, string[]>();
/**
 * 문서수 조회 때 딸려온 상위글의 제목+작성일(postdate).
 *
 * 같은 blog.json?display=10 응답에 postdate 가 이미 들어 있다 — 예전엔 버렸다.
 * 그걸 남겨두면 추가 쿼터 없이 "상위글이 전부 오늘인가(=양산블로그 도배)"를
 * 셀 수 있다. 이슈 틈새 판정에서 문서수 절대값보다 강한 '머리 잡힘' 신호다.
 */
export interface RecentBlogPost {
  title: string;
  postdate: string; // YYYYMMDD (없으면 빈 문자열)
}
const recentBlogPostMeta = new Map<string, RecentBlogPost[]>();
const RECENT_TITLES_CAP = 4_000;

function rememberBlogTitles(keyword: string, items: unknown): void {
  if (!Array.isArray(items)) return;
  const meta: RecentBlogPost[] = items
    .map((item) => ({
      title: String((item as { title?: string })?.title || '').replace(/<[^>]+>/g, '').trim(),
      postdate: String((item as { postdate?: string })?.postdate || '').trim(),
    }))
    .filter((post) => post.title.length > 0);
  if (meta.length === 0) return;
  const titles = meta.map((post) => post.title);
  const key = normalizeNaverBlogBroadQuery(keyword);
  if (recentBlogTitles.size >= RECENT_TITLES_CAP) {
    const oldest = recentBlogTitles.keys().next();
    if (!oldest.done) recentBlogTitles.delete(oldest.value);
  }
  if (recentBlogPostMeta.size >= RECENT_TITLES_CAP) {
    const oldest = recentBlogPostMeta.keys().next();
    if (!oldest.done) recentBlogPostMeta.delete(oldest.value);
  }
  recentBlogTitles.set(key, titles);
  recentBlogPostMeta.set(key, meta);
}

/** 못 받았으면 빈 배열이 아니라 null 이다 — '없다'와 '못 봤다'를 구분한다. */
export function takeRecentBlogTitles(keyword: string): string[] | null {
  const key = normalizeNaverBlogBroadQuery(keyword);
  return recentBlogTitles.get(key) ?? null;
}

/** 상위글 제목+작성일. 못 받았으면 null('없다'와 '못 봤다' 구분). */
export function takeRecentBlogPostMeta(keyword: string): RecentBlogPost[] | null {
  const key = normalizeNaverBlogBroadQuery(keyword);
  return recentBlogPostMeta.get(key) ?? null;
}

export async function getNaverBlogDocumentCount(
  keyword: string,
  options: NaverBlogDocumentCountOptions = {},
): Promise<number | null> {
  const broadQuery = normalizeNaverBlogBroadQuery(keyword);
  const key = documentCountCacheKey(broadQuery);
  if (!key) return null;
  const known = bigCountWithoutCall(broadQuery);
  if (known !== undefined) return known;
  const canShare = !options.signal;
  const configScope = options.config?.clientId || 'environment';
  const inFlightKey = `${options.forceFresh === true ? 'fresh' : 'cached'}:${configScope}:${key}`;
  if (canShare) {
    const existing = naverBlogDocumentCountInFlight.get(inFlightKey);
    if (existing) return existing;
  }
  const task = fetchNaverBlogDocumentCount(broadQuery, options);
  if (canShare) naverBlogDocumentCountInFlight.set(inFlightKey, task);
  try {
    return await task;
  } finally {
    if (canShare && naverBlogDocumentCountInFlight.get(inFlightKey) === task) {
      naverBlogDocumentCountInFlight.delete(inFlightKey);
    }
  }
}

export interface NaverBlogDocumentCountOptions {
  forceFresh?: boolean;
  config?: { clientId?: string; clientSecret?: string };
  signal?: AbortSignal;
  timeoutMs?: number;
}

async function fetchNaverBlogDocumentCount(
  keyword: string,
  options: NaverBlogDocumentCountOptions,
): Promise<number | null> {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (options.signal?.aborted) controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  const requestedTimeoutMs = Number(options.timeoutMs);
  const timeoutMs = Number.isFinite(requestedTimeoutMs) && requestedTimeoutMs > 0
    ? Math.min(requestedTimeoutMs, NAVER_BLOG_OPENAPI_MAX_TIMEOUT_MS)
    : NAVER_BLOG_OPENAPI_DEFAULT_TIMEOUT_MS;
  try {
    const cached = options.forceFresh ? null : getCachedNaverBlogDocumentCount(keyword);
    if (cached !== null) {
      console.log(`[NAVER-BLOG-API] cache hit: "${keyword}" = ${cached.toLocaleString()}`);
      return cached;
    }

    const fallbackConfig = options.config
      ? {
        clientId: options.config.clientId || process.env['NAVER_CLIENT_ID'] || '',
        clientSecret: options.config.clientSecret || process.env['NAVER_CLIENT_SECRET'] || '',
      }
      : (() => {
        const config = EnvironmentManager.getInstance().getConfig();
        return {
          clientId: config.naverClientId || process.env['NAVER_CLIENT_ID'] || '',
          clientSecret: config.naverClientSecret || process.env['NAVER_CLIENT_SECRET'] || '',
        };
      })();
    
    /*
     * API HUB 키만 있어도 잰다(2026-09-15). 2026-06-25 이후 새로 발급한 사용자는 HUB 키뿐이다.
     * 호출은 naverApiFetch 가 HUB 주소 · 헤더로 바꿔 보내므로 옛 키가 없어도 된다.
     */
    const hubConfigured = isApiHubConfigured();
    const hasConfiguredCredential = getNaverBlogOpenApiCredentials(fallbackConfig).length > 0 || hubConfigured;
    const quotaBlocked = isNaverBlogOpenApiQuotaBlocked(fallbackConfig);
    console.log(`[NAVER-BLOG-API] document count lookup: "${keyword}" (${hasConfiguredCredential ? 'queued' : 'no-key'})`);
    if (!hasConfiguredCredential || quotaBlocked) {
      if (quotaBlocked) {
        console.warn(`[NAVER-BLOG-API] OpenAPI key pool quota cooldown active, skip document lookup: "${keyword}"`);
      } else {
        console.error(`[NAVER-BLOG-API] ❌ API 키가 설정되지 않았습니다!`);
      }
      return null;
    }
    
    const encodedKeyword = encodeURIComponent(keyword);
    /*
     * display=10 으로 받는다. 예전에는 1 이었다 — 문서수(total)만 쓰고 제목은 버렸다.
     *
     * 같은 호출이고 쿼터도 같은데, 제목 10개를 함께 받으면 **Bright Data 를 태우기
     * 전에** "이미 누가 정면으로 썼는가" 를 무료로 셀 수 있다. 실측(2026-08-12, 26건):
     * 이 무료 판정이 BD 판정과 88% 일치했고, 어긋난 3건은 전부 "무료는 통과·BD는 탈락"
     * 방향이라 **좋은 키워드를 잘못 버리지는 않았다.**
     */
    const apiUrl = `https://openapi.naver.com/v1/search/blog.json?query=${encodedKeyword}&display=10`;
    
    console.log(`[NAVER-BLOG-API] API 호출: ${apiUrl}`);
    
    return await runInNaverBlogOpenApiRequestSlot(async () => {
      if (controller.signal.aborted) throw new Error('document count lookup aborted');
      // Start the network deadline only after this request owns the serialized
      // slot. Large batches may wait in the queue, but that wait must not spend
      // the actual fetch timeout before the request has even started.
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
      try {
      // Re-select inside the serialized slot. A preceding request may have
      // placed the previously selected credential into quota cooldown.
      const activeCredential = selectNaverBlogOpenApiCredential(fallbackConfig);
      // 옛 키를 못 골라도 HUB 키가 있으면 보낸다 — naverApiFetch 가 HUB 헤더를 붙인다. 할당량 쿨다운 중이면 쉰다.
      if (!activeCredential && !(hubConfigured && !isNaverBlogOpenApiQuotaBlocked(fallbackConfig))) return null;
      const response = await naverApiFetch(apiUrl, {
        method: 'GET',
        headers: activeCredential
          ? {
            'X-Naver-Client-Id': activeCredential.clientId,
            'X-Naver-Client-Secret': activeCredential.clientSecret
          }
          : {},
        signal: controller.signal,
      });
      console.log(`[NAVER-BLOG-API] 응답 상태: ${response.status} ${response.statusText}`);
      if (!response.ok) {
        const errorText = await response.text();
        console.error(`[NAVER-BLOG-API] ❌ API 호출 실패 (${response.status})`);
        console.error(`[NAVER-BLOG-API] 오류 내용: ${errorText}`);
        if (isApiHubResponse(response)) {
          // A HUB reply says nothing about the legacy OpenAPI key. A daily-limit 429 is already
          // recorded per HUB key by naverApiFetch; any other HUB 429 is a short rate-limit backoff.
          if (response.status === 429) markNaverBlogOpenApiRateLimited();
        } else if (response.status === 429 && isNaverBlogOpenApiRateLimitedText(errorText)) {
          markNaverBlogOpenApiRateLimited();
        } else if (response.status === 429 || isNaverBlogOpenApiQuotaExceededText(errorText)) {
          markNaverBlogOpenApiQuotaBlocked(activeCredential);
        }
        return null;
      }
      const data = await response.json() as { total?: number; lastBuildDate?: string; items?: any[] };
      if (data.total === undefined || !Number.isFinite(data.total) || data.total < 0) {
        console.warn(`[NAVER-BLOG-API] ⚠️ total 필드 없음:`, data);
        return null;
      }
      rememberBlogTitles(keyword, data.items);
      if (isTotalCapped(data.total)) {
        cappedUntilByKey.set(documentCountCacheKey(keyword), Date.now() + CAPPED_KEEP_MS);
        console.log(`[NAVER-BLOG-API] 문서수 200개 이상: "${keyword}" (정확한 수는 네이버가 알려 주지 않음)`);
        return null;
      }
      console.log(`[NAVER-BLOG-API] ✅ API 문서수: "${keyword}" = ${data.total.toLocaleString()}개`);
      setCachedNaverBlogDocumentCount(keyword, data.total);
      return data.total;
      } finally {
        clearTimeout(timeoutId);
      }
    });
    
  } catch (error) {
    if (error instanceof ApiHubQuotaExhaustedError) {
      // Already reported once with the one-sentence message; no stack trace per keyword.
      return null;
    }
    console.error('[NAVER-BLOG-API] ❌ 문서 수 조회 오류:', error);
    return null;
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
  }
}


/**
 * 여러 키워드의 문서 수를 배치로 조회합니다.
 * @param keywords 검색할 키워드 배열
 * @param delay 요청 간 딜레이 (ms)
 * @returns 키워드별 문서 수 맵
 */
export async function getNaverBlogDocumentCounts(
  keywords: string[],
  delay: number = 100
): Promise<Map<string, number | null>> {
  const results = new Map<string, number | null>();
  
  for (const keyword of keywords) {
    try {
      const count = await getNaverBlogDocumentCount(keyword);
      results.set(keyword, count);
      
      // Rate limit 방지
      if (delay > 0) {
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    } catch (e) {
      results.set(keyword, null);
    }
  }
  
  return results;
}
