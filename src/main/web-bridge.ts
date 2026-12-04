/**
 * 웹 브리지 — leaderspro.kr 웹 화면이 **사용자 PC 의 클로드코드(구독)** 를
 * 쓰게 하는 통로 (사장님 지시 2026-08-17: "API 키 말고 클로드코드를 웹에서").
 *
 *   웹(사이트 UI) → http://127.0.0.1:47615 → 이 브리지 → agentCli(구독 실행) → 응답
 *
 * 실행은 전부 사용자 본인 기기에서 본인 구독으로 일어난다 — 사이트는 화면일
 * 뿐이다. 그래서 약관·비용 문제가 없다.
 *
 * 보안 원칙:
 *   - 127.0.0.1 에만 바인드 — 밖에서 못 들어온다.
 *   - Origin 허용목록 — leaderspro.kr 계열만. 다른 사이트의 브라우저 요청은 403.
 *   - **임의 프롬프트 통로가 아니다** — 키워드 하나를 받아 고정 템플릿 추론
 *     (레인 인사이트)만 수행한다. 브리지가 구독의 오픈 프록시가 되면 안 된다.
 *   - 자격증명을 받지도 저장하지도 않는다.
 *   - Chrome PNA(사설망 접근) 프리플라이트에 Access-Control-Allow-Private-Network
 *     로 응답한다 — 이게 없으면 https 공개 페이지 → 로컬호스트 fetch 가 막힌다.
 *
 * 순수 Node http — electron 무의존이라 vitest 로 그대로 검증한다.
 */

import http from 'http';
import { radarMeasurementKeys, type RadarAnalysisInput } from './radar-analysis-service';
import { handleHomefeedRoute, HOMEFEED_ROUTE_PREFIX, type HomefeedBridgeDeps } from './homefeed/bridge-routes';
import { handleBoardRoute, type BoardBridgeDeps } from './board-bridge-routes';
import { handleMyBlogRoute, type MyBlogBridgeDeps } from './my-blog-bridge-routes';
import { handleBenchmarkTitleRoute, type BenchmarkTitleBridgeDeps } from './benchmark-title-bridge';
import { handleOperatorRoute, OPERATOR_PREFIX, officialOperatorOrigin, type AffiliateOperatorDeps } from './affiliate-operator-routes';

export const WEB_BRIDGE_PORT = 47615;

const ALLOWED_ORIGINS: ReadonlySet<string> = new Set([
  'https://leaderspro.kr',
  'https://www.leaderspro.kr',
  // 로컬 개발·프리뷰
  'http://localhost:5173',
  'http://localhost:4173',
]);

/*
 * LDB IMAGE ULTRA 확장이 같은 기기에서 이 브리지를 읽을 수 있게 한다 (2026-09-17).
 * 확장 ID 는 설치마다 달라서 목록에 못 박을 수 없으므로 크롬 확장 주소 형식만 본다.
 * 남의 웹사이트는 이 형식을 만들 수 없다 — chrome-extension: 스킴은 브라우저가 붙인다.
 */
const EXTENSION_ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;

export function originAllowed(origin: string): boolean {
  return ALLOWED_ORIGINS.has(origin) || EXTENSION_ORIGIN.test(origin);
}

/*
 * 지식인 답변 생성은 질문 전문(최대 3,000자 ≈ 9KB UTF-8)을 싣는다 —
 * 4KB 로는 본문이 잘려 400 이 났을 것이다. 여전히 로컬 왕복의 작은 몸집이다.
 */
const MAX_BODY_BYTES = 32768;

export interface WebBridgeDeps {
  affiliateOperator?: AffiliateOperatorDeps;
  boards?: BoardBridgeDeps;
  /** 사이트 '내 블로그' 탭 — 네이버 로그인 상태·로그인 창 열기·내 블로그 체급 기록(2026-09-30). */
  myBlog?: MyBlogBridgeDeps;
  /** 홈판 벤치마크 소재 제목 즉석 생성(2026-10-07). */
  benchmarkTitles?: BenchmarkTitleBridgeDeps;
  radarAnalyze?: (input: RadarAnalysisInput) => Promise<unknown>;
  appVersion: string;
  /** 3사 CLI 상태(설치·로그인·가용) — detectAgent 묶음. */
  getAgentStatuses: () => Promise<unknown>;
  /** 고정 템플릿 추론(레인 인사이트). 임의 프롬프트는 받지 않는다. */
  forgeInsights: (keyword: string, options?: { loose?: boolean }) => Promise<unknown>;
  /** 마인드맵·수요 분석. light=연쇄용 경량(AI 1콜). 없으면 경로가 안 열린다. */
  analyzeDemand?: (keyword: string, light?: boolean) => Promise<unknown>;
  /** 30일 트렌드(데이터랩 실측). 없으면 그 경로는 열리지 않는다. */
  trend30?: (keyword: string) => Promise<unknown>;
  /**
   * 지식인 답변 생성(사장님 확정 2026-08-20) — 고정 템플릿(답변 교리)에 질문을
   * 끼워 본인 구독으로 돌린다. 임의 프롬프트 통로가 아닌 것은 다른 경로와 같다.
   * 게시는 하지 않는다 — 초안 텍스트만 돌려주고 사용자가 직접 단다.
   */
  kinAnswer?: (input: {
    title: string; body: string; withLink: boolean; blogUrl: string;
    /** 사용자가 고른 엔진. 빈 값이면 순서대로 시도한다. */
    provider?: string;
  }) => Promise<unknown>;
  /**
   * 글감 추론(사장님 지적 2026-08-22 "연동이 문제 있으면 절대 안 된다").
   *
   * 사이트의 유튜브 글감·레이더 카드는 클라우드 워커만 불렀다. 워커는 사이트에
   * 저장된 토큰이 있어야 돌고 이 PC 의 CLI 로그인에는 닿을 수 없어서, 앱이 다
   * 연동돼 있어도 "연동하세요"가 떴다. 그 화면들이 여기로 넘어온다.
   *
   * 재료만 받는다 — 임의 프롬프트를 받아 주면 사용자가 방문한 아무 사이트나
   * 이 PC 의 구독을 태울 수 있다. 문장은 앱이 만든다.
   */
  postIdeas?: (input: {
    kind: 'keyword' | 'kin';
    keyword: string; context: string; title: string; body: string;
    provider?: string;
  }) => Promise<unknown>;
  /**
   * 글감 주제 판정(쇼핑 · 정책 · AI) — 검색어 목록만 받는다(2026-09-16, 워커에서 앱으로 옮김).
   * 사이트 AI 는 앱 브리지 전용이다(사장님 결정 "브리지 전용으로 정리"). 문장은 앱이 만든다.
   */
  gapTopics?: (input: { keywords: string[]; provider?: string }) => Promise<unknown>;
  /** 이 앱이 센 엔진 사용량(최근 5시간 · 24시간 호출 수). 서비스가 준 한도(%)가 아니다. */
  agentUsage?: () => Promise<unknown>;
  /**
   * 홈판 신호(STORY RADAR v2.0, 2026-09-16) — /v1/bridge/homefeed/*. 판정은 이 PC 앱이 쌓은 스냅샷으로,
   * 제목 · 원고 · 이미지는 사용자가 누를 때만 내 구독 에이전트로 돈다. 재료(스토리 id · 고른 id · 설정 값)만 받는다.
   */
  homefeed?: HomefeedBridgeDeps;
  /**
   * 외부유입 레이더 평가 — 사이트 토큰이 죽어도 앱 구독으로 이어 간다.
   * 재료(후보 목록 + 내 글 요지)만 받고 문장은 앱이 만든다.
   */
  radarEvaluate?: (input: {
    items: Array<{ title: string; source: string; link: string }>;
    myTitle: string; mySummary: string;
    provider?: string;
  }) => Promise<unknown>;
  /**
   * 글 진단 — 사이트의 [글 분석하기]가 이 경로로 넘어온다
   * (사장님 지시 2026-08-28: "제미나이를 사용할 수 있게 해 줘").
   *
   * 제미나이·코덱스·그록은 이 PC 의 구독 로그인이라 사이트 서버가 못 쓴다.
   * 그 엔진을 고른 사람의 진단은 여기서 본인 구독으로 돈다.
   *
   * 재료만 받는다 — 다른 경로와 같은 규칙이다. 프롬프트는 우리 서버(워커)에서
   * 앱이 직접 받아 온다. 브라우저가 건네는 문장을 그대로 실행하지 않는다.
   */
  postAnalyze?: (input: {
    title: string; link: string; platform: string;
    kwQuery: string; kwRank: number | null;
    extQuery: string; extRank: number | null;
    titleRank: number | null; titleRankMeasured: boolean;
    keys: Record<string, string>;
    provider?: string;
  }) => Promise<unknown>;
  /**
   * 애드센스 실측 RPM(사장님 지시 2026-08-28 "글 RPM 확인하기").
   *
   * 애드센스 토큰은 **앱 밖으로 안 나간다**. 클로드 토큰과 다르다 — 수익 자료라
   * 사이트가 들고 있을 이유가 없다. 사이트는 결과 숫자만 받는다.
   *
   * 남의 글 RPM 은 애초에 없다: 수익도 페이지뷰도 계정 주인만 볼 수 있다.
   * 그래서 이 경로는 **내 계정 실적**만 낸다. 지어낸 값은 없다.
   */
  adsenseStatus?: () => Promise<unknown>;
  /** 구글 로그인 창을 이 PC 에서 띄운다. 자격증명이 없으면 받아서 저장한다. */
  adsenseLogin?: (args: { clientId: string; clientSecret: string; switchAccount: boolean }) => Promise<unknown>;
  /**
   * includeToday: 오늘까지 포함한다. 방금 올린 글을 보려면 이래야 한다 —
   * 끝을 어제로 두면 오늘 글은 아예 안 나온다(사장님 지적 2026-08-28:
   * "글을 올렸다면 그 글의 RPM 을 실시간으로 알 수 있잖아").
   */
  adsenseRpm?: (input: { days: number; currencyCode: string; limit: number; includeToday: boolean }) => Promise<unknown>;
  /**
   * 글 하나의 **날짜별** RPM(사장님 지시 2026-08-28).
   * RPM 은 고정이 아니다 — 시작점이 낮으면 접고, 높게 시작하면 트래픽을 붓는다.
   * 나중에 오른 글은 언제부터 올랐는지가 보여야 이유를 찾을 수 있다.
   */
  adsensePageRpm?: (input: { pageUrl: string; days: number; currencyCode: string }) => Promise<unknown>;
  /** 앱 설정의 API 키 묶음(사이트 '내 API 키' 필드명으로) — 같은 기기 사이트만 받는다. */
  apiKeys?: () => Promise<unknown>;
  /** 사이트에서 저장한 키 → 앱 설정(2026-10-07 앱 ↔ 사이트 한 몸). body = { keys, savedAt }. */
  apiKeysSave?: (body: unknown) => Promise<unknown>;
  /**
   * CLI 로그인 시작(사장님 지시 2026-08-20 "나머지도 버튼으로 바로 연동") —
   * 코덱스·제미나이·그록은 OAuth 리다이렉트가 이 PC 로 오므로 사이트가 직접
   * 받을 수 없다. 앱이 CLI 로그인을 띄우고 브라우저를 여는 것이 유일한 길이다.
   * 결과는 상태(로그인 여부)로만 돌려준다 — 자격증명은 앱 밖으로 안 나간다.
   */
  agentLogin?: (provider: string, switchAccount?: boolean) => Promise<unknown>;
  /**
   * 어드민 작업자(사장님 전용 UX: "토큰도 알아서, 자동 연동").
   * 브리지가 이 PC 의 gh 인증으로 GitHub 를 대신 부른다 — 토큰이 브라우저에
   * 갈 일이 없다. 방문자 PC 에는 gh 인증이 없으므로 그냥 실패할 뿐이다.
   */
  adminWorker?: {
    status: () => Promise<unknown>;
    dispatchTest: () => Promise<unknown>;
  };
  /**
   * 크롬 확장(LEWORD 세션 연결)이 보낸 네이버·토스 쿠키 저장 — 쓰기 전용(2026-10-29).
   * 쿠키를 돌려주는 GET 은 없다. 검증·저장은 deps 가 한다(응답에 쿠키 값 없음).
   */
  affiliateSession?: (body: unknown) => Promise<unknown>;
}

/** 제휴 세션 쿠키 — 네이버·토스 쿠키가 수백 개일 수 있어 따로 넉넉히 둔다(그래도 작은 상한). */
const MAX_AFFILIATE_SESSION_BYTES = 262144;

function readBody(req: http.IncomingMessage, maxBytes: number = MAX_BODY_BYTES): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('본문이 너무 큽니다.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function json(res: http.ServerResponse, code: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

export function createWebBridge(deps: WebBridgeDeps): http.Server {
  return http.createServer(async (req, res) => {
    const origin = String(req.headers.origin || '');

    /*
     * Origin 이 있는데 허용목록 밖이면 CORS 헤더 없이 403 — 남의 사이트가
     * 방문자 브라우저를 통해 이 브리지를 부리는 것을 막는다.
     * Origin 이 없는 요청(로컬 도구·curl)은 같은 기기 사용자의 것이므로 허용.
     */
    if (origin && !originAllowed(origin)) {
      json(res, 403, { ok: false, error: '허용되지 않은 출처입니다.' });
      return;
    }
    /*
     * 실행(POST)은 출처가 있어야 한다(2026-10-20 보안 점검). 브라우저는 다른 사이트에서 보내는 POST 에 늘 출처를 붙인다 —
     * 출처가 없으면 브라우저 밖 프로그램이다. 상태 확인 같은 GET 은 그대로 둔다. 내부 점검 스크립트는 사이트 출처를 붙여 부른다.
     */
    if (!origin && req.method === 'POST') {
      json(res, 403, { ok: false, error: '출처가 없는 실행 요청은 받지 않습니다.' });
      return;
    }
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }

    if (req.method === 'OPTIONS') {
      const operatorRoute = String(req.url || '').startsWith(OPERATOR_PREFIX);
      if (operatorRoute && !officialOperatorOrigin(origin)) { json(res, 403, { ok: false }); return; }
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', operatorRoute ? 'content-type, x-leword-user' : 'content-type');
      // Chrome PNA — 공개 https 페이지가 로컬호스트에 접근할 때 요구한다.
      if (req.headers['access-control-request-private-network'] === 'true') {
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
      }
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      if (String(req.url || '').startsWith(OPERATOR_PREFIX)) {
        if (!deps.affiliateOperator) { json(res, 404, { ok: false }); return; }
        await handleOperatorRoute(req, res, deps.affiliateOperator, { readBody, json });
        return;
      }
      /*
       * 제휴 세션 쿠키 수신 — 크롬 확장 출처(chrome-extension://)만. 사이트 출처도 거절한다:
       * 로그인 쿠키를 쓰는 통로라 방문한 웹페이지가 부리면 안 된다. 본문 상한 256KB.
       */
      if (deps.affiliateSession && req.method === 'POST' && req.url === '/affiliate-session') {
        if (!EXTENSION_ORIGIN.test(origin)) { json(res, 403, { ok: false, error: '크롬 확장에서만 보낼 수 있습니다.' }); return; }
        let parsed: unknown;
        try { parsed = JSON.parse((await readBody(req, MAX_AFFILIATE_SESSION_BYTES)) || ''); } catch { json(res, 400, { ok: false, error: '본문이 올바르지 않습니다.' }); return; }
        try {
          json(res, 200, { ok: true, result: await deps.affiliateSession(parsed) });
        } catch (error: unknown) {
          json(res, 400, { ok: false, error: (error instanceof Error ? error.message : '저장하지 못했습니다.').slice(0, 100) });
        }
        return;
      }
      if (deps.boards && await handleBoardRoute(req, res, deps.boards, { readBody, json, siteOriginAllowed: (value) => ALLOWED_ORIGINS.has(value) })) return;
      if (deps.myBlog && await handleMyBlogRoute(req, res, deps.myBlog, { json, siteOriginAllowed: (value) => ALLOWED_ORIGINS.has(value) })) return;
      if (deps.benchmarkTitles && await handleBenchmarkTitleRoute(req, res, deps.benchmarkTitles, { readBody, json, siteOriginAllowed: (value) => ALLOWED_ORIGINS.has(value) })) return;
      if (deps.homefeed && String(req.url || '').startsWith(HOMEFEED_ROUTE_PREFIX)) {
        await handleHomefeedRoute(req, res, deps.homefeed, { readBody, json });
        return;
      }

      if (req.method === 'GET' && req.url === '/v1/bridge/status') {
        const agents = await deps.getAgentStatuses();
        json(res, 200, { ok: true, app: 'leword', version: deps.appVersion, agents });
        return;
      }

      if (req.method === 'POST' && req.url === '/v1/bridge/ai-subs') {
        let keyword = '';
        let loose = false;
        try {
          const parsed = JSON.parse((await readBody(req)) || '{}');
          keyword = String(parsed?.keyword || '').trim();
          /*
           * loose: 문제해결형 프레임 밖의 실존 검색어까지 받는다.
           * LDB 확장은 후보를 기대수익 순으로 줄 세우므로 재료가 넓을수록 쓸모가 있다.
           * 기본은 기존 그대로(엄격) — LEWORD 자체 화면의 결과를 바꾸지 않는다.
           */
          loose = parsed?.loose === true;
        } catch {
          json(res, 400, { ok: false, error: '본문이 JSON 이 아닙니다.' });
          return;
        }
        if (!keyword || keyword.length > 60) {
          json(res, 400, { ok: false, error: '키워드가 비었거나 너무 깁니다.' });
          return;
        }
        const result = await deps.forgeInsights(keyword, { loose });
        json(res, 200, { ok: true, result });
        return;
      }

      /*
       * 마인드맵 — 사이트에서도 앱과 같은 두뇌를 쓴다.
       *
       * 지금까지 웹의 "마인드맵 확장키워드"는 /leword 소개로 보내는 링크였다.
       * 앱 기능이라 웹에서는 못 돌린다고 적어 뒀는데, 브리지가 생긴 뒤로는
       * 그 전제가 사라졌다 — 사용자 PC 의 앱이 켜져 있으면 본인 구독으로
       * 돌릴 수 있다. 실측 확장어 + "왜 검색하나"를 그대로 돌려준다.
       */
      if (deps.analyzeDemand && req.method === 'POST' && req.url === '/v1/bridge/mindmap') {
        let keyword = '';
        let light = false;
        try {
          const parsed = JSON.parse((await readBody(req)) || '{}');
          keyword = String(parsed?.keyword || '').trim();
          light = parsed?.light === true;
        } catch {
          json(res, 400, { ok: false, error: '본문이 JSON 이 아닙니다.' });
          return;
        }
        if (!keyword || keyword.length > 60) {
          json(res, 400, { ok: false, error: '키워드가 비었거나 너무 깁니다.' });
          return;
        }
        json(res, 200, { ok: true, result: await deps.analyzeDemand(keyword, light) });
        return;
      }

      /*
       * 30일 트렌드 — 앱의 그래프와 같은 실측(데이터랩)을 웹에도 준다.
       * "앱은 되는데 웹은 안 되고 이러면 안 된다"(사장님, 2026-08-18).
       */
      if (deps.trend30 && req.method === 'POST' && req.url === '/v1/bridge/trend') {
        let keyword = '';
        try {
          const parsed = JSON.parse((await readBody(req)) || '{}');
          keyword = String(parsed?.keyword || '').trim();
        } catch {
          json(res, 400, { ok: false, error: '본문이 JSON 이 아닙니다.' });
          return;
        }
        if (!keyword || keyword.length > 60) {
          json(res, 400, { ok: false, error: '키워드가 비었거나 너무 깁니다.' });
          return;
        }
        json(res, 200, { ok: true, result: await deps.trend30(keyword) });
        return;
      }

      if (deps.kinAnswer && req.method === 'POST' && req.url === '/v1/bridge/kin-answer') {
        let title = '';
        let body = '';
        let withLink = false;
        let blogUrl = '';
        let provider = '';
        try {
          const parsed = JSON.parse((await readBody(req)) || '{}');
          title = String(parsed?.title || '').trim().slice(0, 200);
          body = String(parsed?.body || '').trim().slice(0, 4000);
          withLink = parsed?.withLink === true;
          blogUrl = String(parsed?.blogUrl || '').trim().slice(0, 300);
          // 허용목록 밖 값은 버린다 — 임의 문자열이 실행 경로로 흘러가지 않게.
          const wanted = String(parsed?.provider || '').trim();
          provider = ['claude', 'codex', 'gemini', 'grok'].includes(wanted) ? wanted : '';
        } catch {
          json(res, 400, { ok: false, error: '본문이 JSON 이 아닙니다.' });
          return;
        }
        if (!title) {
          json(res, 400, { ok: false, error: '질문 제목이 비었습니다.' });
          return;
        }
        if (withLink && !blogUrl) {
          json(res, 400, { ok: false, error: '링크 추가를 켰는데 글 주소가 비었습니다.' });
          return;
        }
        json(res, 200, { ok: true, result: await deps.kinAnswer({ title, body, withLink, blogUrl, provider }) });
        return;
      }

      /*
       * 앱에 저장된 API 키(네이버 오픈·API HUB·검색광고·유튜브)를 사이트로 — 사장님 2026-09-09
       * "앱에서 에이전트 연동이 되면 나머지도 자연스럽게 연동되어야. 앱에서든 사이트에서든 하나처럼".
       * 방어선은 같은 기기 127.0.0.1 + Origin 허용목록이다. 사이트는 받은 키를 자기
       * 브라우저 저장소에 넣고 계정 동기화(keySync)로 다른 기기까지 옮긴다.
       */
      if (deps.apiKeys && req.method === 'POST' && req.url === '/v1/bridge/api-keys') {
        // 저장된 키를 돌려주는 통로라 사이트 출처만(2026-10-20) — 크롬 확장은 형식만 맞으면 아무 확장이나 통과하기 때문이다.
        if (!ALLOWED_ORIGINS.has(origin)) { json(res, 403, { ok: false, error: '사이트에서만 쓸 수 있습니다.' }); return; }
        json(res, 200, { ok: true, result: await deps.apiKeys() });
        return;
      }

      /*
       * 사이트에서 저장한 키를 앱 설정에 넣는다 — 사장님 2026-10-07 "둘이 한 몸이 되어야 정상". 충돌은 마지막 저장이 이긴다(사이트가 판정).
       * 읽기와 달리 **쓰기는 leaderspro.kr 출처만** 받는다 — 출처 없는 로컬 도구 · 크롬 확장은 앱 설정을 못 바꾼다.
       * 받은 키는 앱이 다시 거른다(아는 칸 · 값 있는 것만 — 빈 값으로 덮지 않음). 로그에 남기지 않는다.
       */
      if (deps.apiKeysSave && req.method === 'POST' && req.url === '/v1/bridge/api-keys-save') {
        if (!origin || !ALLOWED_ORIGINS.has(origin)) { json(res, 403, { ok: false, error: '사이트에서만 쓸 수 있습니다.' }); return; }
        let parsed: unknown;
        try { parsed = JSON.parse((await readBody(req)) || ''); } catch { json(res, 400, { ok: false, error: '본문이 올바르지 않습니다.' }); return; }
        if (!parsed || typeof parsed !== 'object') { json(res, 400, { ok: false, error: '본문이 올바르지 않습니다.' }); return; }
        json(res, 200, { ok: true, result: await deps.apiKeysSave(parsed) });
        return;
      }

      /*
       * 외부유입 레이더 평가 — 사이트 토큰이 죽어도 앱으로 이어 가기 위한 통로
       * (사장님 지시 2026-08-23: "레이더도 앱으로 넘어가게 붙여 줘").
       *
       * 다른 통로와 같은 원칙이다 — **재료만 받는다.** 임의 프롬프트는 안 받는다.
       * 여기서 받는 것은 후보 목록(제목·판·주소)과 내 글 요지뿐이고,
       * 프롬프트 조립은 앱이 한다.
       */
      if (deps.radarAnalyze && req.method === 'POST' && req.url === '/v1/bridge/radar-analyze') {
        let input: RadarAnalysisInput;
        try {
          const parsed = JSON.parse((await readBody(req)) || '{}');
          const url = String(parsed?.url || '').trim();
          const target = new URL(url);
          if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password || url.length > 2000) throw new Error('invalid URL');
          const wanted = String(parsed?.provider || '');
          input = { url, keys: radarMeasurementKeys(parsed?.keys), provider: ['claude', 'codex', 'gemini', 'grok'].includes(wanted) ? wanted : '' };
        } catch {
          json(res, 400, { ok: false, error: '올바른 글 주소와 JSON 본문을 입력해 주세요.' });
          return;
        }
        json(res, 200, { ok: true, result: await deps.radarAnalyze(input) });
        return;
      }

      if (deps.radarEvaluate && req.method === 'POST' && req.url === '/v1/bridge/radar-evaluate') {
        let items: Array<{ title: string; source: string; link: string }> = [];
        let myTitle = '';
        let mySummary = '';
        let provider = '';
        try {
          const parsed = JSON.parse((await readBody(req)) || '{}');
          const raw = Array.isArray(parsed?.items) ? parsed.items : [];
          items = raw.slice(0, 40).map((row: unknown) => {
            const item = (row || {}) as Record<string, unknown>;
            return {
              title: String(item.title || '').trim().slice(0, 200),
              source: String(item.source || '').trim().slice(0, 40),
              link: String(item.link || '').trim().slice(0, 400),
            };
          }).filter((row: { title: string }) => row.title);
          myTitle = String(parsed?.myTitle || '').trim().slice(0, 200);
          mySummary = String(parsed?.mySummary || '').trim().slice(0, 600);
          const wanted = String(parsed?.provider || '').trim();
          provider = ['claude', 'codex', 'gemini', 'grok'].includes(wanted) ? wanted : '';
        } catch {
          json(res, 400, { ok: false, error: '본문이 JSON 이 아닙니다.' });
          return;
        }
        if (items.length === 0) {
          json(res, 400, { ok: false, error: '평가할 후보가 없습니다.' });
          return;
        }
        json(res, 200, { ok: true, result: await deps.radarEvaluate({ items, myTitle, mySummary, provider }) });
        return;
      }

      if (deps.postIdeas && req.method === 'POST' && req.url === '/v1/bridge/post-ideas') {
        let kind: 'keyword' | 'kin' = 'keyword';
        let keyword = '';
        let context = '';
        let title = '';
        let body = '';
        let provider = '';
        try {
          const parsed = JSON.parse((await readBody(req)) || '{}');
          kind = parsed?.kind === 'kin' ? 'kin' : 'keyword';
          keyword = String(parsed?.keyword || '').trim().slice(0, 60);
          context = String(parsed?.context || '').trim().slice(0, 200);
          title = String(parsed?.title || '').trim().slice(0, 200);
          body = String(parsed?.body || '').trim().slice(0, 4000);
          // 허용목록 밖 값은 버린다 — 임의 문자열이 실행 경로로 흘러가지 않게.
          const wanted = String(parsed?.provider || '').trim();
          provider = ['claude', 'codex', 'gemini', 'grok'].includes(wanted) ? wanted : '';
        } catch {
          json(res, 400, { ok: false, error: '본문이 JSON 이 아닙니다.' });
          return;
        }
        if (kind === 'keyword' && !keyword) {
          json(res, 400, { ok: false, error: '검색어가 비었습니다.' });
          return;
        }
        if (kind === 'kin' && !title) {
          json(res, 400, { ok: false, error: '질문 제목이 비었습니다.' });
          return;
        }
        json(res, 200, { ok: true, result: await deps.postIdeas({ kind, keyword, context, title, body, provider }) });
        return;
      }

      /*
       * 글감 주제 판정(쇼핑 · 정책 · AI) — 2026-09-16 워커에서 옮겼다(사이트 AI 는 앱 브리지 전용).
       * 재료만 받는다: 검색어는 문자열만 · 60자 · 최대 60개(워커와 같은 한도), 엔진 이름은 허용목록만.
       */
      if (deps.gapTopics && req.method === 'POST' && req.url === '/v1/bridge/gap-topics') {
        let keywords: string[] = [];
        let provider = '';
        try {
          const parsed = JSON.parse((await readBody(req)) || '{}');
          keywords = Array.isArray(parsed?.keywords)
            ? parsed.keywords
              .map((keyword: unknown) => (typeof keyword === 'string' ? keyword.trim().slice(0, 60) : ''))
              .filter(Boolean)
              .slice(0, 60)
            : [];
          const wanted = String(parsed?.provider || '').trim();
          provider = ['claude', 'codex', 'gemini', 'grok'].includes(wanted) ? wanted : '';
        } catch {
          json(res, 400, { ok: false, error: '본문이 JSON 이 아닙니다.' });
          return;
        }
        if (keywords.length === 0) {
          json(res, 400, { ok: false, error: '판정할 검색어가 없습니다.' });
          return;
        }
        json(res, 200, { ok: true, result: await deps.gapTopics({ keywords, provider }) });
        return;
      }

      // 이 앱이 센 엔진 사용량 — 사이트 사용량 칸이 토큰으로 서비스 한도를 조회하던 것을 바꿨다(2026-09-16).
      if (deps.agentUsage && req.method === 'GET' && req.url === '/v1/bridge/agent-usage') {
        json(res, 200, { ok: true, result: await deps.agentUsage() });
        return;
      }

      /*
       * 글 진단 — 재료만 받는다. 프롬프트는 앱이 워커에서 받아 온다.
       * 사이트 키를 함께 받는 이유는 실측(경쟁자 문서·순위)이 방문자 본인 쿼터로
       * 돌아야 하기 때문이다. 이 값은 워커로만 나가고 디스크에 남기지 않는다.
       */
      if (deps.postAnalyze && req.method === 'POST' && req.url === '/v1/bridge/post-analyze') {
        let input;
        try {
          const parsed = JSON.parse((await readBody(req)) || '{}');
          const num = (value: unknown) => (Number(value) > 0 ? Number(value) : null);
          const wanted = String(parsed?.provider || '').trim();
          input = {
            title: String(parsed?.title || '').trim().slice(0, 200),
            link: String(parsed?.link || '').trim().slice(0, 400),
            platform: String(parsed?.platform || '').trim().slice(0, 40),
            kwQuery: String(parsed?.kwQuery || '').trim().slice(0, 100),
            kwRank: num(parsed?.kwRank),
            extQuery: String(parsed?.extQuery || '').trim().slice(0, 100),
            extRank: num(parsed?.extRank),
            titleRank: num(parsed?.titleRank),
            titleRankMeasured: parsed?.titleRankMeasured !== false,
            keys: (parsed?.keys && typeof parsed.keys === 'object') ? parsed.keys as Record<string, string> : {},
            // 허용목록 밖 값은 버린다 — 임의 문자열이 실행 경로로 흘러가지 않게.
            provider: ['claude', 'codex', 'gemini', 'grok'].includes(wanted) ? wanted : '',
          };
        } catch {
          json(res, 400, { ok: false, error: '본문이 JSON 이 아닙니다.' });
          return;
        }
        if (!input.title || !input.link) {
          json(res, 400, { ok: false, error: '글 제목/주소가 비었습니다.' });
          return;
        }
        json(res, 200, { ok: true, result: await deps.postAnalyze(input) });
        return;
      }

      /* 애드센스 연결 상태 — 무엇이 없어서 못 쓰는지까지 말한다. */
      if (deps.adsenseStatus && req.method === 'GET' && req.url === '/v1/bridge/adsense-status') {
        json(res, 200, { ok: true, result: await deps.adsenseStatus() });
        return;
      }

      /*
       * 구글 로그인 시작. 자격증명(Client ID/Secret)은 이 PC 의 앱으로만 간다 —
       * 사이트 서버를 거치지 않는다(브리지는 127.0.0.1 전용이다).
       * 저장된 값이 있으면 빈 채로 불러도 된다.
       */
      if (deps.adsenseLogin && req.method === 'POST' && req.url === '/v1/bridge/adsense-login') {
        let clientId = '';
        let clientSecret = '';
        let switchAccount = false;
        try {
          const parsed = JSON.parse((await readBody(req)) || '{}');
          clientId = String(parsed?.clientId || '').trim().slice(0, 200);
          clientSecret = String(parsed?.clientSecret || '').trim().slice(0, 200);
          switchAccount = parsed?.switchAccount === true;
        } catch {
          json(res, 400, { ok: false, error: '본문이 JSON 이 아닙니다.' });
          return;
        }
        json(res, 200, { ok: true, result: await deps.adsenseLogin({ clientId, clientSecret, switchAccount }) });
        return;
      }

      if (deps.adsenseRpm && req.method === 'POST' && req.url === '/v1/bridge/adsense-rpm') {
        let days = 1;
        let currencyCode = 'USD';
        let limit = 500;
        let includeToday = true;
        try {
          const parsed = JSON.parse((await readBody(req)) || '{}');
          days = Math.max(1, Math.min(365, Math.floor(Number(parsed?.days) || 1)));
          includeToday = parsed?.includeToday !== false;
          // ISO-4217 은 대문자 세 글자다. 그 밖의 값은 버리고 기본값으로 간다.
          const wanted = String(parsed?.currencyCode || '').trim().toUpperCase();
          currencyCode = /^[A-Z]{3}$/.test(wanted) ? wanted : 'USD';
          limit = Math.max(1, Math.min(5000, Math.floor(Number(parsed?.limit) || 500)));
        } catch {
          json(res, 400, { ok: false, error: '본문이 JSON 이 아닙니다.' });
          return;
        }
        json(res, 200, { ok: true, result: await deps.adsenseRpm({ days, currencyCode, limit, includeToday }) });
        return;
      }

      if (deps.adsensePageRpm && req.method === 'POST' && req.url === '/v1/bridge/adsense-page-rpm') {
        let pageUrl = '';
        let days = 30;
        let currencyCode = 'USD';
        try {
          const parsed = JSON.parse((await readBody(req)) || '{}');
          pageUrl = String(parsed?.pageUrl || '').trim().slice(0, 500);
          days = Math.max(1, Math.min(365, Math.floor(Number(parsed?.days) || 30)));
          const wanted = String(parsed?.currencyCode || '').trim().toUpperCase();
          currencyCode = /^[A-Z]{3}$/.test(wanted) ? wanted : 'USD';
        } catch {
          json(res, 400, { ok: false, error: '본문이 JSON 이 아닙니다.' });
          return;
        }
        if (!pageUrl) {
          json(res, 400, { ok: false, error: '글 주소가 비었습니다.' });
          return;
        }
        json(res, 200, { ok: true, result: await deps.adsensePageRpm({ pageUrl, days, currencyCode }) });
        return;
      }

      if (deps.agentLogin && req.method === 'POST' && req.url === '/v1/bridge/agent-login') {
        let provider = '';
        // 계정 바꾸기 — 기존 자격증명을 지우고 로그인을 새로 띄운다.
        let switchAccount = false;
        try {
          const parsed = JSON.parse((await readBody(req)) || '{}');
          provider = String(parsed?.provider || '').trim();
          switchAccount = parsed?.switchAccount === true;
        } catch {
          json(res, 400, { ok: false, error: '본문이 JSON 이 아닙니다.' });
          return;
        }
        // 허용목록 밖 문자열이 셸로 흘러가지 않게 여기서 못박는다.
        if (!['claude', 'codex', 'gemini', 'grok'].includes(provider)) {
          json(res, 400, { ok: false, error: '알 수 없는 제공자입니다.' });
          return;
        }
        json(res, 200, { ok: true, result: await deps.agentLogin(provider, switchAccount) });
        return;
      }

      if (deps.adminWorker && req.method === 'GET' && req.url === '/v1/bridge/admin/worker-status') {
        json(res, 200, { ok: true, result: await deps.adminWorker.status() });
        return;
      }

      if (deps.adminWorker && req.method === 'POST' && req.url === '/v1/bridge/admin/worker-test') {
        json(res, 200, { ok: true, result: await deps.adminWorker.dispatchTest() });
        return;
      }

      json(res, 404, { ok: false, error: '없는 경로입니다.' });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      json(res, 500, { ok: false, error: message.slice(0, 200) });
    }
  });
}

/** 127.0.0.1 전용으로 연다. 이미 떠 있으면(다른 창) 조용히 물러난다. */
export function startWebBridge(deps: WebBridgeDeps): http.Server {
  const server = createWebBridge(deps);
  server.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE') {
      console.log('[WEB-BRIDGE] 이미 실행 중 — 이 창은 브리지를 띄우지 않는다.');
      return;
    }
    console.error('[WEB-BRIDGE] 서버 오류:', error.message);
  });
  server.listen(WEB_BRIDGE_PORT, '127.0.0.1', () => {
    console.log(`[WEB-BRIDGE] 웹 ↔ 클로드코드 브리지 대기 중 — 127.0.0.1:${WEB_BRIDGE_PORT}`);
  });
  return server;
}
