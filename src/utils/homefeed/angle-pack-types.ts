/** Shapes shared by the angle-pack writer and its checks (2026-12-25). */
export interface PackSource { title: string; url: string; at?: string; text: string }
export interface PackMaterial {
  id: string;
  keyword: string;
  category: string;
  title: string;
  /** Benchmark posts: what has already been written. Labelled 원문1, 원문2 … */
  posts: PackSource[];
  /** News search results. Labelled 기사1, 기사2 … */
  news: PackSource[];
  /** What people really type, from the search box. */
  suggestions: string[];
}
export interface PackFact { text: string; url: string }
export interface PackHook extends PackFact { word: string }
export interface PackAngle { kind: AngleKind; why: string; search: string; /** Words that find this angle in the news; '' when they could not be backed. */ keyword: string; photo: string; titles: string[]; facts: PackFact[] }
export interface AnglePack { /** One of PACK_TOPICS, or '' when the answer named none of them. */ topic: string; seen: string; hooks: PackHook[]; angles: PackAngle[]; avoid: string[] }

/** What a title puts in front. The names are shown on the card's buttons, so they stay short and plain. */
export const ANGLE_KINDS = ['보이는 것', '나란히 비교', '돈과 값', '다음 일', '옆 사람', '예전과 지금', '조건과 예외', '뜻밖의 사실', '한 말'] as const;
export type AngleKind = (typeof ANGLE_KINDS)[number];

/**
 * NAVER blog topics a post can be filed under (2026-12-28 owner: "show the home-feed topics by category in the app").
 * The collector's own labels follow the blog a post came from, so a subsidy story sat under travel. The writer of the
 * angles has read the material, so it names the topic. The site and the app both map these names; keep the spelling.
 */
export const PACK_TOPICS = ['스타·연예인', '방송', '드라마', '영화', '음악', '공연·전시', '문학·책', '패션·미용', '스포츠', '게임', '자동차', 'IT·컴퓨터', '비즈니스·경제', '부동산', '사회·정치', '건강·의학', '국내여행', '세계여행', '맛집', '요리·레시피', '생활 꿀팁', '인테리어·DIY', '육아·결혼', '반려동물', '상품리뷰'] as const;

/** Raise when the rules change: packs made by older rules are rebuilt after the cards that have none. */
export const PACK_RULES = '2026-12-25-angle';
