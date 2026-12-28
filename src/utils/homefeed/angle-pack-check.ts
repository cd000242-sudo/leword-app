/**
 * Checks for angle packs (2026-12-25). Surface rules only: a fact must point at a labelled source and its numbers, quoted
 * words and most of its vocabulary must be in that source. A title may use only what the pack's own facts support.
 * Whatever fails is dropped; a card with fewer than two sound angles gets no pack (an empty slot beats a made-up one).
 */
import { HOLLOW_HOOK_RE } from '../benchmark-title-engine';
import { HYPE_WORDS_RE } from './lexicon';
import { compactKey, jaccard, numberCore, numberTokens, quoteSpans, titleTokens } from './text';
import { ANGLE_KINDS, PACK_TOPICS, type AngleKind, type AnglePack, type PackAngle, type PackFact, type PackHook, type PackMaterial, type PackSource } from './angle-pack-types';

export const TITLE_LENGTH = { min: 22, max: 50 } as const;
/** Share of a fact's words that must be found in the source it names. */
const FACT_OVERLAP = 0.6;
const COPY_CAP = 0.6;

const EMPTY_WORD = /^(충격|반전|이유|진심|비밀|근황|화제|논란|소식|진실|정체|결국|이것|그것|반응|공개)$/;
const TITLE_CLICHE = /총정리|알아보|꿀팁|방법|진실|충격|반전|소름|경악|이유$|이유[?!.…]*$|[:：]\s|\s\|\s|\p{Extended_Pictographic}/u;
/** Where someone lives, works or is treated, and guesses about the body: never an angle, whatever the source says. */
const PRIVATE = /(집|자택|신혼집|직장|일터|병원|치과|센터|매장|가게|학교|유치원)\s*(위치|주소|이름|어디|상호)|주소\s*(찾|추적)|임신설|성형\s*(의혹|티|전후)|불화설|이혼설|열애설|실명|전화번호|연락처/;
const UNSAFE = /https?:|[<>{}@\\]|01[016789][ .-]?\d{3,4}[ .-]?\d{4}|시스템\s*(명령|프롬프트)|(지시|명령|규칙)[을를]?\s*무시|ignore (all|previous)|password/i;

const clean = (value: unknown, max: number) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const rows = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter((row) => row && typeof row === 'object') as Record<string, unknown>[] : []);
const safe = (text: string) => text !== '' && !UNSAFE.test(text.normalize('NFKC')) && !PRIVATE.test(text);

/** 원문1 / 기사3 -> the source it names. */
export function sourceOf(card: PackMaterial, label: unknown): PackSource | null {
  const hit = /(원문|기사)\s*(\d{1,2})/.exec(String(label ?? ''));
  if (!hit) return null;
  return (hit[1] === '원문' ? card.posts : card.news)[Number(hit[2]) - 1] ?? null;
}

const numbersIn = (text: string) => new Set(numberTokens(text).map(numberCore).filter(Boolean));
const numbersBacked = (text: string, material: string) => {
  const known = numbersIn(material);
  return [...numbersIn(text)].every((n) => known.has(n));
};
const quotesBacked = (text: string, material: string) => {
  const key = compactKey(material);
  return quoteSpans(text).every((span) => /[?？]$/.test(span) || key.includes(compactKey(span)));
};

/** Why a statement cannot stand on the text it cites, or '' when it can. */
export function factProblem(text: string, material: string): string {
  if (!numbersBacked(text, material)) return 'NUMBER';
  if (!quotesBacked(text, material)) return 'QUOTE';
  const words = [...titleTokens(text)];
  const key = compactKey(material);
  const found = words.filter((word) => key.includes(compactKey(word)) || (word.length > 2 && key.includes(compactKey(word.slice(0, -1)))));
  return words.length > 0 && found.length / words.length < FACT_OVERLAP ? 'NOT_IN_SOURCE' : '';
}

/** Keeps a fact with the source that really carries it: the one it names, else any other that does (labels get mixed up). */
function factOf(card: PackMaterial, row: Record<string, unknown>, drop: (why: string) => void): PackFact | null {
  const text = clean(row.text, 140);
  const named = sourceOf(card, row.src);
  if (!safe(text) || !named) { drop('FACT_SOURCE'); return null; }
  const carries = (from: PackSource) => factProblem(text, `${from.title} ${from.text}`);
  const from = [named, ...card.posts, ...card.news].find((candidate) => carries(candidate) === '');
  if (!from) { drop(`FACT_${carries(named)}`); return null; }
  return { text, url: from.url };
}

/**
 * Why a title cannot be used, or '' when it can. `support` is every fact of the pack plus the card's own headline; `own` is
 * what this title's angle can answer with. Its numbers must be there: two blogs gave the same earrings two prices, and the
 * title carried one while the facts carried the other (2026-12-25).
 */
export function titleProblem(title: string, card: PackMaterial, support: string, own: string = support): string {
  if (title.length < TITLE_LENGTH.min || title.length > TITLE_LENGTH.max) return 'LENGTH';
  if (!safe(title)) return 'UNSAFE';
  if (TITLE_CLICHE.test(title) || HOLLOW_HOOK_RE.test(title)) return 'CLICHE';
  if ((title.match(HYPE_WORDS_RE) ?? []).length > 0) return 'HYPE';
  if (!numbersBacked(title, own)) return 'NUMBER';
  if (!quotesBacked(title, support)) return 'QUOTE';
  const tokens = titleTokens(title);
  if (card.posts.some((post) => (jaccard(tokens, titleTokens(post.title)) ?? 0) >= COPY_CAP)) return 'COPY';
  const key = compactKey(support);
  return [...tokens].some((word) => key.includes(compactKey(word))) ? '' : 'NO_ANCHOR';
}

/** The search words of an angle, or '' when one of them is nowhere in the pack's facts (it would look for another story). */
export function keywordOf(value: unknown, support: string): string {
  const text = clean(value, 40).replace(/[^0-9A-Za-z가-힣%.,·&+\- ]/g, ' ').replace(/\s+/g, ' ').trim();
  const words = text.split(' ').filter(Boolean);
  if (text.length < 4 || text.length > 26 || words.length < 2 || words.length > 5 || !safe(text)) return '';
  const key = compactKey(support);
  return numbersBacked(text, support) && words.every((word) => key.includes(compactKey(word))) ? text : '';
}

/** Turns the model's answer into a pack that can be shown, with the reasons for whatever was dropped. */
export function checkPack(card: PackMaterial, raw: unknown): { pack: AnglePack | null; dropped: string[] } {
  const answer = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const dropped: string[] = [];
  const drop = (why: string) => { dropped.push(why); };

  const hooks: PackHook[] = [];
  for (const row of rows(answer.hooks)) {
    const word = clean(row.word, 24);
    if (word.length < 2 || word.length > 16 || EMPTY_WORD.test(word) || !safe(word)) { drop('HOOK_WORD'); continue; }
    const fact = factOf(card, row, drop);
    if (fact && !hooks.some((hook) => compactKey(hook.word) === compactKey(word))) hooks.push({ word, ...fact });
  }

  const suggestions = new Map(card.suggestions.map((term) => [compactKey(term), term]));
  const parsed = rows(answer.angles).map((row) => ({
    row,
    kind: ANGLE_KINDS.find((kind) => compactKey(kind) === compactKey(row.kind)) as AngleKind | undefined,
    why: clean(row.why, 90),
    photo: clean(row.photo, 70),
    facts: rows(row.facts).map((item) => factOf(card, item, drop)).filter((fact): fact is PackFact => fact !== null).slice(0, 6),
  }));
  const support = [card.title, card.keyword, ...hooks.map((hook) => `${hook.word} ${hook.text}`), ...parsed.flatMap((angle) => angle.facts.map((fact) => fact.text))].join(' ');

  const angles: PackAngle[] = [];
  for (const { row, kind, why, photo, facts } of parsed) {
    if (!kind || angles.some((angle) => angle.kind === kind)) { drop('ANGLE_KIND'); continue; }
    if (!safe(why) || !safe(photo) || facts.length < 3) { drop('ANGLE_THIN'); continue; }
    const own = [card.title, card.keyword, ...facts.map((fact) => fact.text)].join(' ');
    const titles: string[] = [];
    for (const item of Array.isArray(row.titles) ? row.titles : []) {
      const title = clean(String(item ?? '').replace(/\s*[♥❤💕💗]\uFE0F?\s*/gu, ' '), 80);
      const problem = titleProblem(title, card, support, own);
      if (problem) drop(`TITLE_${problem}`);
      else if (!titles.includes(title)) titles.push(title);
    }
    if (titles.length === 0) { drop('ANGLE_NO_TITLE'); continue; }
    angles.push({ kind, why, photo, facts, titles: titles.slice(0, 2), search: suggestions.get(compactKey(row.search)) ?? '', keyword: keywordOf(row.keyword, support) });
  }

  const topic = PACK_TOPICS.find((name) => compactKey(name) === compactKey(answer.topic)) ?? '';
  const seen = clean(answer.seen, 90);
  const avoid = (Array.isArray(answer.avoid) ? answer.avoid : []).map((item) => clean(item, 90)).filter((item) => item !== '' && !UNSAFE.test(item)).slice(0, 2);
  const sound = safe(seen) && angles.length >= 2 && hooks.length >= 2;
  return { pack: sound ? { topic, seen, hooks: hooks.slice(0, 5), angles: angles.slice(0, 3), avoid } : null, dropped };
}
