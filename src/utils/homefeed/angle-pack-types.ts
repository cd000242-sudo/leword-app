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
export interface PackAngle { kind: AngleKind; why: string; search: string; photo: string; titles: string[]; facts: PackFact[] }
export interface AnglePack { seen: string; hooks: PackHook[]; angles: PackAngle[]; avoid: string[] }

/** What a title puts in front. The names are shown on the card's buttons, so they stay short and plain. */
export const ANGLE_KINDS = ['보이는 것', '나란히 비교', '돈과 값', '다음 일', '옆 사람', '예전과 지금', '조건과 예외', '뜻밖의 사실', '한 말'] as const;
export type AngleKind = (typeof ANGLE_KINDS)[number];

/** Raise when the rules change: packs made by older rules are rebuilt after the cards that have none. */
export const PACK_RULES = '2026-12-25-angle';
