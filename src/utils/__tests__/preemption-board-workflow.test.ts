import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { NAVER_BLOG_TOPICS } from '../naver-blog-topics';

/**
 * 선점 보드 워크플로가 **실제로 돌 수 있는지**를 파일만 보고 가른다.
 *
 * 왜 필요한가: 워크플로가 자격증명을 `NAVER_SEARCHAD_*`(밑줄 없음)로 넘겼는데
 * EnvironmentManager 가 읽는 이름은 `NAVER_SEARCH_AD_*`(밑줄 있음)였다.
 * 값이 비어도 예외가 안 난다 — 그냥 빈 문자열이 되고 스크립트가
 * "자격증명이 필요합니다"로 죽는다. 주 2회짜리 배치라 다음 실패까지 사흘이 걸리고,
 * 그때도 로그를 봐야만 안다. 이름 하나가 어긋난 것을 파일 대조로 잡는다.
 */

const root = path.join(__dirname, '..', '..', '..');
const workflow = fs.readFileSync(
    path.join(root, '.github', 'workflows', 'preemption-board.yml'),
    'utf8',
);
const environmentManager = fs.readFileSync(
    path.join(root, 'src', 'utils', 'environment-manager.ts'),
    'utf8',
);
const publishScript = fs.readFileSync(
    path.join(root, 'scripts', 'publish-preemption-board.js'),
    'utf8',
);

/**
 * 주제 목록은 **두 곳**에 손으로 적혀 있다 — 워크플로의 `--topics=` 와 발행의
 * ACTIVE_TOPICS. 한쪽만 늘리면 조용히 어긋난다:
 *   워크플로만 늘리면  그 주제를 파긴 하는데 발행 게이트가 전부 걸러 낸다
 *   발행만 늘리면      실릴 행이 아예 안 생긴다
 * 공연·전시 레인을 열 때(2026-09-07) 실제로 둘 다 고쳐야 했다. 다음에 주제를
 * 더할 사람이 한쪽을 빠뜨리지 않도록 여기서 대조한다.
 */
function topicsInWorkflow(): string[] {
    const match = workflow.match(/--topics=([^\s]+)/);
    return match ? match[1].split(',').filter(Boolean) : [];
}

/**
 * 발행이 싣는 주제.
 *
 * 두 꼴을 다 읽는다. 32주제 전면 개방(2026-09-07)에서 손으로 적던 목록을
 * naver-blog-topics 단일 출처로 바꿨는데, 그때 이 파서가 옛 꼴만 알아서 "발행 0종"
 * 이라고 잘못 알렸다 — 테스트가 스스로 잡은 것이라 파서를 새 꼴에 맞춘다.
 *   새 꼴  new Set(NAVER_BLOG_TOPICS.map(...))  → 그 목록이 곧 주제다
 *   옛 꼴  new Set(['사회·정치', ...])          → 리터럴을 센다(주석은 지우고)
 */
function topicsInPublishGate(): string[] {
    if (/const ACTIVE_TOPICS = new Set\(\s*NAVER_BLOG_TOPICS\b/.test(publishScript)) {
        return NAVER_BLOG_TOPICS.map((entry) => entry.label);
    }
    const block = publishScript.match(/const ACTIVE_TOPICS = new Set\(\[([\s\S]*?)\]\)/);
    if (!block) return [];
    // 주석부터 지운다 — 설명 안의 따옴표까지 주제로 세면 안 된다(이 테스트가 잡아냈다).
    const code = block[1].replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    return [...code.matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

/** 워크플로가 스텝에 심는 네이버 자격증명 환경변수 이름. */
function naverEnvKeysInWorkflow(): string[] {
    const matches = workflow.matchAll(/^\s+(NAVER_[A-Z_]+):\s*\$\{\{\s*secrets\./gm);
    return [...new Set([...matches].map((m) => m[1] as string))];
}

/** EnvironmentManager 가 실제로 읽는 환경변수 이름. */
function envKeysReadByManager(): Set<string> {
    const matches = environmentManager.matchAll(/process\.env\['([A-Za-z0-9_]+)'\]/g);
    return new Set([...matches].map((m) => m[1] as string));
}

describe('선점 보드 워크플로 — 자격증명 이름', () => {
    it('워크플로가 넘기는 네이버 키 이름을 EnvironmentManager 가 전부 읽는다', () => {
        const readable = envKeysReadByManager();
        const passed = naverEnvKeysInWorkflow();

        // 이름을 하나도 안 넘기면 대조가 무의미하게 통과한다.
        expect(passed.length).toBeGreaterThanOrEqual(5);

        const unreadable = passed.filter((key) => !readable.has(key));
        expect(unreadable).toEqual([]);
    });

    it('밑줄 빠진 옛 이름을 다시 쓰지 않는다', () => {
        expect(/NAVER_SEARCHAD_/.test(workflow)).toBe(false);
    });

    it('사이트 발행은 개인 토큰이 아니라 배포키로 한다', () => {
        // 개인 토큰은 계정 전체 권한을 CI 로 들고 들어오고, 재로그인하면 조용히 깨진다.
        expect(/ssh-key:\s*\$\{\{\s*secrets\.SITE_REPO_SSH_KEY\s*\}\}/.test(workflow)).toBe(true);
        expect(/SITE_REPO_TOKEN/.test(workflow)).toBe(false);
    });

    it('자리 판정 스텝에도 문서수 조회용 오픈 API 키가 있고, 화면은 직접 연다(2026-12-24)', () => {
        // 블로그 문서수를 못 재면 비율 게이트가 통째로 건너뛰어진다.
        const seatStep = workflow.slice(workflow.indexOf('- name: 자리 판정'));
        expect(/NAVER_CLIENT_ID/.test(seatStep)).toBe(true);
        expect(/--fetcher=direct/.test(seatStep)).toBe(true);
        // 닫힌 유료 계정의 열쇠를 요구하면 회차가 시작도 못 한다.
        expect(/secrets\.BRIGHTDATA_TOKEN/.test(workflow)).toBe(false);
    });
});

describe('선점 보드 워크플로 — 주제 목록', () => {
    it('워크플로가 파는 주제와 발행이 싣는 주제가 같다', () => {
        const dug = topicsInWorkflow();
        const published = topicsInPublishGate();
        expect(dug.length).toBeGreaterThan(0);
        expect([...dug].sort()).toEqual([...published].sort());
    });

    it('공연·전시 레인이 두 곳에 다 열려 있다(사장님 지시 2026-09-07)', () => {
        expect(topicsInWorkflow()).toContain('공연·전시');
        expect(topicsInPublishGate()).toContain('공연·전시');
    });

    it('파는 주제에는 씨앗이 있어야 한다 — 조용한 0건을 막는다', async () => {
        const { BLOG_TOPIC_COVERAGE } = await import('../blog-topic-coverage');
        for (const topic of topicsInWorkflow()) {
            const coverage = BLOG_TOPIC_COVERAGE.find((entry) => entry.topic === topic);
            expect(coverage, `${topic} 이 커버리지 표에 없다`).toBeTruthy();
            expect(coverage!.seedTerms.length, `${topic} 에 씨앗이 없다`).toBeGreaterThan(0);
        }
    });
});

/**
 * 발굴을 러너 4대로 쪼갠 뒤(2026-09-07) 생긴 조용한 실패 자리를 막는다.
 *
 * 왜 쪼갰나: 첫 32주제 회차가 4시간 11분이었고 잡 제한이 300분이라 여유가
 * 49분뿐이었다. 공급을 늘리려면 표본을 늘려야 하는데 한 잡에서 늘리면 제한에
 * 걸려 회차 전체가 0행으로 죽는다.
 */
describe('선점 보드 워크플로 — 샤딩', () => {
    /** 매트릭스에 적힌 샤드 번호. */
    function matrixShards(): number[] {
        const block = workflow.match(/matrix:\s*\n\s*shard:\s*\[([^\]]+)\]/);
        if (!block) return [];
        return block[1].split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n));
    }

    /** 발굴 명령이 스크립트에 넘기는 --shards= 값. */
    function declaredShardCount(): number | null {
        const match = workflow.match(/--shards=(\d+)/);
        return match ? Number(match[1]) : null;
    }

    /*
     * 이게 이 블록에서 제일 중요한 테스트다. 둘이 어긋나면 **아무도 안 죽고**
     * 주제가 사라진다. 매트릭스가 4인데 --shards=8 이면 주제의 절반은 파는
     * 러너가 아예 없어서 그냥 안 실린다 — 로그에도 안 남는다.
     */
    it('매트릭스 샤드 수와 --shards= 값이 같다', () => {
        const matrix = matrixShards();
        expect(matrix.length).toBeGreaterThan(0);
        expect(declaredShardCount()).toBe(matrix.length);
    });

    it('샤드 번호가 0부터 빠짐없이 이어진다', () => {
        const matrix = matrixShards();
        expect([...matrix].sort((a, b) => a - b)).toEqual(matrix.map((_, i) => i));
    });

    /*
     * 샤드가 죽으면 아티팩트가 안 생기고, 합치기의 glob 이 그 파일을 애초에
     * 안 넘긴다 — 파일 수만 세면 누락이 안 보인다. --expect 가 그걸 드러내는데,
     * 매트릭스와 어긋나면 도로 눈이 먼다.
     */
    it('합치기의 --expect 도 매트릭스 샤드 수와 같다', () => {
        const expected = workflow.match(/--expect=(\d+)/);
        expect(expected).toBeTruthy();
        expect(Number(expected![1])).toBe(matrixShards().length);
    });

    it('샤드 하나가 죽어도 나머지가 계속 판다', () => {
        // fail-fast 가 켜져 있으면 샤드 하나의 플레이크가 회차 전체를 취소시킨다.
        expect(/fail-fast:\s*false/.test(workflow)).toBe(true);
    });

    it('샤드 결과를 합치는 스텝이 있고, 절단보다 먼저 온다', () => {
        const merge = workflow.indexOf('candidate-shards.js');
        const trim = workflow.indexOf('trim-candidates.js');
        expect(merge).toBeGreaterThan(-1);
        expect(trim).toBeGreaterThan(merge);
    });

    /*
     * 예산 장부와 최초 관측 장부는 기록자가 하나여야 한다. 샤드마다 BD 를 태우면
     * 마지막에 커밋한 샤드가 나머지 사용량을 덮어써서 월 상한이 무력해진다 —
     * 장부를 tmpdir 에 두어 회차마다 잃었던 2026-08-22 사고와 같은 모양이다.
     */
    it('BD 를 태우는 스텝은 워크플로에 한 곳뿐이다', () => {
        const occurrences = workflow.match(/preemption-board-batch\.js/g) || [];
        expect(occurrences.length).toBe(1);
    });

    it('씨앗 창고는 한 번만 만든다 — 샤드마다 만들면 같은 호출을 4번 쓴다', () => {
        const occurrences = workflow.match(/build-seed-db\.js/g) || [];
        expect(occurrences.length).toBe(1);
    });

    it('발굴 샤드는 저마다 다른 이름으로 결과를 올린다', () => {
        // 이름이 겹치면 마지막 샤드가 앞 샤드를 덮어써서 주제가 통째로 사라진다.
        expect(/name:\s*candidates-shard-\$\{\{\s*matrix\.shard\s*\}\}/.test(workflow)).toBe(true);
    });
});

/**
 * 씨앗 창고만 돌리는 길(2026-09-08).
 *
 * 힌트 창구를 열면서 실제 응답을 감사해야 하는데, 로컬엔 검색광고 키가 없고
 * 워크플로를 통째로 돌리면 BD 크레딧이 나간다. seedsOnly 입력으로 씨앗 잡만
 * 돌려 로그의 순위 구간 표본을 읽는다 — 무료 호출 200여 회뿐이다.
 */
describe('선점 보드 워크플로 — 씨앗만 돌리기', () => {
    it('seedsOnly 입력이 선언돼 있다', () => {
        expect(/seedsOnly:/.test(workflow)).toBe(true);
    });

    /*
     * 발굴과 발행 **둘 다** 막아야 한다. 발굴만 막으면 발행이 always() 로 돌아
     * 샤드 없이 합치기에서 죽고, 발행만 막으면 발굴이 무료 API 를 다 태운다.
     */
    it('seedsOnly 가 켜지면 발굴·발행 잡이 모두 멈춘다', () => {
        const guards = workflow.match(/inputs\.seedsOnly\s*!=\s*'true'/g) || [];
        expect(guards.length).toBeGreaterThanOrEqual(2);
    });

    it('seedsOnly 면 창고를 강제로 다시 긁는다 — 3일 안쪽이면 그냥 끝나 감사가 안 된다', () => {
        const seedsJob = workflow.slice(workflow.indexOf('seeds:'), workflow.indexOf('discover:'));
        expect(/--force/.test(seedsJob)).toBe(true);
    });
});

describe('선점 보드 워크플로 — 실행 시각', () => {
    /*
     * cron 은 UTC 다. 한국 월요일 07:00 은 UTC 일요일 22:00, 금요일 07:00 은
     * UTC 목요일 22:00 이라 요일 필드가 0,4 다. 1,5 를 적으면 한국 시간으로
     * 화요일·토요일에 돈다 — 지시받은 요일과 다르게 도는데 아무도 안 죽는다.
     */
    it('주 2회, 한국 월·금 아침에 돈다 — 사장님 2026-09-11 "월·금 주 2회로 되돌려라"', () => {
        const crons = [...workflow.matchAll(/cron:\s*'(\S+) (\S+) \S+ \S+ (\S+)'/g)];
        expect(crons.length, '예약이 없다').toBeGreaterThan(0);
        /*
         * 2026-09-12: 한 회차를 세 틱으로 늘렸다(06:23·07:23·08:23 KST). 깃허브가 틱을
         * 통째로 떨어뜨리기 때문이다 — 8/14 부터 8회 전부 성공했는데 09-11 금요일 틱만
         * 실행 기록이 없었다. 그래서 여기서 크론 문자열을 그대로 박아 두지 않는다.
         * 지켜야 할 사실은 **한국 요일이 월·금이고 아침 시간대라는 것** 뿐이다.
         * 헛돌지 않는 것은 guard 잡이 맡는다(아래 따로 검사한다).
         */
        const days = new Set<number>();
        for (const [, minute, hourField, dayField] of crons) {
            for (const h of hourField.split(',')) {
                const utcHour = Number(h);
                const kstHour = (utcHour + 9) % 24;
                // UTC 에서 9시간을 더해 자정을 넘기면 한국 요일이 하루 밀린다
                const shift = utcHour + 9 >= 24 ? 1 : 0;
                for (const d of dayField.split(',')) days.add((Number(d) + shift) % 7);
                // 2026-09-12: 깃허브 예약이 한결같이 2시간쯤 늦게 떠서 예약을 2시간 앞당겼다(04:23·05:23·06:23).
                // 그래서 아침 회차의 아래쪽 경계가 4시다. 위쪽 9시는 그대로 — 그 뒤는 아침이 아니다.
                expect(kstHour, `한국 ${kstHour}시는 아침 회차가 아니다`).toBeGreaterThanOrEqual(4);
                expect(kstHour, `한국 ${kstHour}시는 아침 회차가 아니다`).toBeLessThanOrEqual(9);
                expect(Number(minute), '정각은 깃허브가 몰려서 떨어뜨린다 — :23 으로 둔다').toBe(23);
            }
        }
        expect([...days].sort(), '한국 요일이 월(1)·금(5) 이 아니다').toEqual([1, 5]);
    });

    /*
     * 틱을 늘렸으면 문지기가 반드시 있어야 한다. 한 회차가 4시간 + BD 예산이라,
     * 문지기 없이 세 틱이 다 일하면 비용이 세 배가 된다.
     */
    it('먼저 돈 틱이 실었으면 나머지는 곧장 나간다 — 비용 드는 잡 앞에 문지기가 있다', () => {
        expect(workflow, '문지기 잡이 없다').toMatch(/^\s{2}guard:/m);
        expect(workflow, '문지기가 발행본을 안 본다').toContain('board-round-done.js');
        for (const job of ['seeds', 'discover', 'publish']) {
            const at = workflow.indexOf(`${job}:`);
            const body = workflow.slice(at, at + 600);
            // needs: guard  또는  needs: [guard, seeds]  둘 다 받는다
            expect(body, `${job} 잡이 문지기를 안 기다린다`).toMatch(/needs:\s*\[?[\w,\s]*guard/);
            expect(body, `${job} 잡이 문지기 결과를 안 본다`).toContain("needs.guard.outputs.skip != 'true'");
        }
    });

    /*
     * 2026-09-09 에 주 1회·4,000 으로 줄였다가 2026-09-11 되돌렸다.
     * 줄인 채로 두면 보드가 최대 7일 낡는다 — 실측 2026-09-11 금요일에 발행본이 52시간짜리였고,
     * 그 사이 무료 맛보기 다섯 중 넷이 보드에서 사라져 방문자가 카드를 한 장만 봤다.
     *
     * 상한도 같이 올려야 한다. 안 올리면 이름만 주 2회다 — 실측 장부가 이미 golden 6,284 라
     * 4,000 상한에서는 이번 달에 한 콜도 더 못 쓴다.
     *
     * 비용(실측 장부 2026-09-01~11): golden 6,284 · briefs 853 · issue 238 = 7,375콜 → 유료 $3.56.
     * 이 속도로 다음 달: 주 2회면 13,295콜 → 유료 $12.44. 한도 "20달러"(2026-09-07) 안이다.
     */
    it('황금 BD 는 달 11,000·회차 1,200 으로 묶인다 — 주 2회 × 1,200 × 4.3주 ≈ 10,320 이 이론 최대다', () => {
        expect(workflow).toContain('LEWORD_BRIGHTDATA_FEATURE_CAPS: \'{"golden":11000}\'');
        expect(workflow).toContain('--maxPerRun=1200');
    });

    /*
     * 2026-09-12: 예산 모델이 '레인별 몫'에서 '레인 합계 상한'으로 바뀌었다.
     * 그래서 이 레인의 PAID_OVERAGE 는 제 몫(9,000)이 아니라 **계정 전체 상한**을 적는다.
     * 이 레인이 혼자 다 못 먹게 막는 것은 위의 FEATURE_CAPS(golden 11,000)다.
     * 계정 합계가 20달러 안인지는 brightdata-budget-invariant.test.ts 가 세 워크플로를 읽어 잠근다.
     */
    it('회차를 늘렸다고 이 레인이 더 먹지 않는다 — 기능 상한이 그대로다', () => {
        // 따옴표가 섞여 있어 템플릿 리터럴로 적는다 — 역슬래시 이스케이프는 패치 도구가 먹는다(실측).
        expect(workflow).toContain(`LEWORD_BRIGHTDATA_FEATURE_CAPS: '{"golden":11000}'`);
        // 상한은 합계로 보므로, 이웃 장부를 실제로 가리켜야 그 합계가 참이 된다
        expect(workflow, '이웃 장부를 안 가리키면 이 레인만 보고 판단한다').toContain('LEWORD_BRIGHTDATA_QUOTA_PEER_FILES');
    });
});

describe('선점 보드 워크플로 — 비용 순서', () => {
    it('시크릿 확인이 크레딧 쓰는 스텝보다 먼저 온다', () => {
        // 발행 토큰이 없으면 BD 를 다 태우고 마지막 스텝에서 죽는다 — 순수 손실이다.
        const preflight = workflow.indexOf('필수 시크릿 확인');
        const brightData = workflow.indexOf('preemption-board-batch.js');
        expect(preflight).toBeGreaterThan(-1);
        expect(brightData).toBeGreaterThan(preflight);
        // 발행 경로가 막혔는지도 미리 본다. 이게 빠지면 확인의 의미가 없다.
        expect(/SITE_REPO_SSH_KEY[\s\S]{0,80}!=\s*''/.test(workflow)).toBe(true);
    });

    it('무료 후보 발굴과 예산 절단이 BD 자리 판정보다 먼저 온다', () => {
        // 자르기를 건너뛰고 BD 로 넘기면 승인받은 예산을 넘긴다. 한 번 겪었다.
        const discover = workflow.indexOf('후보 발굴');
        const trim = workflow.indexOf('trim-candidates.js');
        const brightData = workflow.indexOf('preemption-board-batch.js');
        expect(discover).toBeGreaterThan(-1);
        expect(trim).toBeGreaterThan(discover);
        expect(brightData).toBeGreaterThan(trim);
    });
});

describe('선점 보드 워크플로 — 씨앗 잡 키', () => {
    it('씨앗 잡에도 오픈 API 키가 있다 — 제목 머리말이 뉴스 제목을 읽는다', () => {
        const seedsJob = workflow.slice(workflow.indexOf('seeds:'), workflow.indexOf('discover:'));
        expect(/NAVER_CLIENT_ID/.test(seedsJob)).toBe(true);
        expect(/NAVER_SEARCH_AD_ACCESS_LICENSE/.test(seedsJob)).toBe(true);
    });

    it('발굴 러너는 검색광고 간격을 러너 수만큼 늘린다 — 4러너 동시 호출 429 방지(2026-09-08)', () => {
        const shards = Number(/--shards=(\d+)/.exec(workflow)?.[1]);
        const interval = Number(/LEWORD_SEARCHAD_MIN_INTERVAL_MS:\s*'(\d+)'/.exec(workflow)?.[1]);
        expect(shards).toBeGreaterThan(1);
        expect(interval).toBe(900 * shards);
    });

    it('BD 예산은 호출 수다 — 통합검색까지 열면 키워드 몫을 절반으로 나눈다(2026-09-09 3,786콜 사고)', () => {
        const batch = fs.readFileSync(path.join(root, 'scripts', 'preemption-board-batch.js'), 'utf8');
        expect(batch).toContain('const callsPerKeyword = withStructure ? 2 : 1;');
        expect(batch).toContain('allocateBudget(byTopic, Math.floor(maxPerRun / callsPerKeyword))');
        expect(batch).not.toContain('const allocation = allocateBudget(byTopic, maxPerRun);');
    });

    it('보드 발행 스텝은 광고 실측을 위해 검색광고 키를 받는다(2026-09-09)', () => {
        const at = workflow.indexOf('- name: 보드 발행');
        const step = workflow.slice(at, workflow.indexOf('- name: 커밋·푸시', at));
        expect(step).toContain('NAVER_SEARCH_AD_ACCESS_LICENSE: ${{ secrets.NAVER_SEARCH_AD_ACCESS_LICENSE }}');
        expect(step).toContain('NAVER_SEARCH_AD_CUSTOMER_ID');
    });

    /*
     * 2026-09-12: 하한은 그대로 500 인데 **무엇을 그 하한에 대는지**가 바뀌었다.
     * 지금 검색량이 아니라 gateVolume — 앞으로 1~6개월 안에 터질 계절이면 피크 값으로 본다.
     * 12월에 터질 말을 9월 검색량으로 자르면 선점할 말이 통째로 사라진다(사장님 지적).
     * 무엇을 살리고 무엇을 안 살리는지는 preempt-volume-gate.test.ts 가 따로 잠근다.
     */
    it('발행 게이트는 하한 500 과 자리(1페이지 빈자리 또는 정면 ≤2)를 요구한다', () => {
        const publish = fs.readFileSync(path.join(root, 'scripts', 'publish-preemption-board.js'), 'utf8');
        expect(publish).toContain('&& gateVolume(row) >= minVolume');
        expect(publish).toContain('&& hasSeat(row)');
        const gate = fs.readFileSync(path.join(root, 'src', 'utils', 'preemption-gate.ts'), 'utf8');
        expect(gate).toContain('minSearchVolume: 500,');
    });
});

describe('선점 보드 워크플로 — 주제당 30 (2026-10-06)', () => {
    // 예약 회차는 inputs 가 비어 `|| 'N'` 기본값으로 돈다 — 손 실행 기본값만 고치면 예약 회차는 그대로다.
    it('예약·손 실행 모두 주제당 목표 30 으로 돈다', () => {
        expect(workflow).toContain("--targetPerTopic=${{ github.event.inputs.targetPerTopic || '30' }}");
        expect(/targetPerTopic:[\s\S]{0,400}?default: '30'/.test(workflow)).toBe(true);
    });

    it('굶은 주제 무료 선별 문턱은 정면 3건이다 — BD 탈락 49% 를 SERP 전에 줄인다', () => {
        expect(workflow).toContain('--starvedFacing=3');
        expect(workflow).not.toContain('--starvedFacing=6');
    });

    it('검증 몫 배분은 단일 출처 모듈을 쓰고, 총 호출 상한은 그대로다', () => {
        const batch = fs.readFileSync(path.join(root, 'scripts', 'preemption-board-batch.js'), 'utf8');
        expect(batch).toContain("require('../src/utils/preemption-budget-allocation')");
        expect(batch).not.toContain('function allocateBudget(');
        expect(workflow).toContain('--maxPerRun=1200');
    });
});
