// M-1 평가 계산(순수 함수). DB 대신 메모리의 임베딩으로 앱 추천과 같은 순서를
// 재현한다:
//   1. 반대 게시판에서 텍스트 cosine 상위 poolK  (findSimilarPosts 와 같은 정렬)
//   2. 두 글 모두 사진이 있으면 이미지 cosine 상위 poolK (findSimilarPostsByImage)
//   3. 두 목록의 합집합(candidatePool)을 rankRecommendationCandidates 로 정렬 -- 앱과 같은 함수
// 벤치마크 게시글은 모두 진행 중 상태라 상태 필터(완료·찾음 제외)는 결과에 영향이 없다.
import { candidatePool, type RankedCandidate } from "@/lib/ai/rankFusion";
import { kstDateOnly } from "@/lib/posts/eventPeriod";
import {
  RECOMMENDATION_MIN_AI_SIMILARITY,
  RECOMMENDATION_TOP_K,
  rankRecommendationCandidates,
  type ProximityContext,
  type ProximityWeights,
  type RecommendationCandidate,
} from "@/lib/recommendation/ranking";

import type { Corpus, CorpusPost } from "./corpus";

export type Vectors = Record<string, { text: number[]; image: number[] | null }>;

export type Variant = { name: string; poolK: number; weights: ProximityWeights | null };

export type MethodMetrics = { n: number; top1: number; recall3: number; recall5: number; mrr: number };

export type VariantResult = {
  variant: Variant;
  overall: MethodMetrics;
  lostToFound: MethodMetrics;
  foundToLost: MethodMetrics;
  byBatch: Record<string, MethodMetrics>;
  byDifficulty: Record<string, MethodMetrics>;
  // 정답보다 위에 혼동 게시글(hard negative·다른 쌍의 정답)이 온 목록 비율.
  confuserAboveAnswer: { lists: number; above: number; rate: number };
  // 최소 AI 유사도(0.35) 적용 뒤 화면에 정답이 남는 비율.
  shownRecall: number;
  // no-match 게시글에서 추천이 하나라도 보이는 비율(오탐 목록 비율). 순서만
  // 바꾸는 변형에서는 풀이 같으면 변하지 않는다.
  noMatchShownRate: number;
  // 쌍별 정답 순위(전후 비교·회귀 확인용).
  ranks: { pairId: string; direction: "lost_to_found" | "found_to_lost"; rank: number | null }[];
};

const r3 = (x: number) => Math.round(x * 1000) / 1000;

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export function metrics(ranks: (number | null)[]): MethodMetrics {
  const n = ranks.length;
  const at = (k: number) => (n ? r3(ranks.filter((r) => r !== null && r <= k).length / n) : 0);
  return { n, top1: at(1), recall3: at(3), recall5: at(5), mrr: n ? r3(ranks.reduce<number>((s, r) => s + (r ? 1 / r : 0), 0) / n) : 0 };
}

export function contextOf(post: CorpusPost): ProximityContext {
  return { campus: post.campus, eventDate: post.eventAt === null ? null : kstDateOnly(new Date(post.eventAt)) };
}

function topBy(source: CorpusPost, targets: CorpusPost[], vectors: Vectors, signal: "text" | "image", k: number): { id: number }[] {
  const sv = vectors[source.key][signal];
  if (!sv) return [];
  return targets
    .flatMap((t) => {
      const tv = vectors[t.key][signal];
      return tv ? [{ id: t.id, score: cosine(sv, tv) }] : [];
    })
    .sort((a, b) => b.score - a.score || a.id - b.id)
    .slice(0, k);
}

export function recommend(source: CorpusPost, corpus: Corpus, vectors: Vectors, variant: Variant): RankedCandidate[] {
  const targets = corpus.posts.filter((p) => p.board !== source.board);
  const byId = new Map(targets.map((t) => [t.id, t]));
  const pool = candidatePool(topBy(source, targets, vectors, "text", variant.poolK), topBy(source, targets, vectors, "image", variant.poolK));
  const sv = vectors[source.key];
  const candidates: RecommendationCandidate[] = pool.map((id) => {
    const t = byId.get(id)!;
    const tv = vectors[t.key];
    return {
      id,
      text: cosine(sv.text, tv.text),
      image: sv.image && tv.image ? cosine(sv.image, tv.image) : null,
      context: contextOf(t),
    };
  });
  return rankRecommendationCandidates(source.board, contextOf(source), candidates, variant.weights, RECOMMENDATION_TOP_K);
}

export function evaluateVariant(corpus: Corpus, vectors: Vectors, variant: Variant): VariantResult {
  const post = (board: "lost" | "found", id: number) => corpus.posts.find((p) => p.board === board && p.id === id)!;
  const rows: { pairId: string; batch: string; difficulty: string; direction: "lost_to_found" | "found_to_lost"; rank: number | null; above: boolean | null; shown: boolean }[] = [];
  for (const pair of corpus.pairs) {
    for (const [direction, src, answer, board] of [
      ["lost_to_found", post("lost", pair.lost), pair.found, "found"],
      ["found_to_lost", post("found", pair.found), pair.lost, "lost"],
    ] as const) {
      const list = recommend(src, corpus, vectors, variant);
      const idx = list.findIndex((c) => c.id === answer);
      const rank = idx < 0 ? null : idx + 1;
      const confusers = new Set(pair.confusers[board]);
      const above = confusers.size ? (rank === null ? list : list.slice(0, rank - 1)).some((c) => confusers.has(c.id)) : null;
      rows.push({ pairId: pair.pairId, batch: pair.batch, difficulty: pair.difficulty, direction, rank, above, shown: idx >= 0 && list[idx].score >= RECOMMENDATION_MIN_AI_SIMILARITY });
    }
  }
  const group = (key: "batch" | "difficulty") =>
    Object.fromEntries([...new Set(rows.map((r) => r[key]))].sort().map((v) => [v, metrics(rows.filter((r) => r[key] === v).map((r) => r.rank))]));
  const withConfusers = rows.filter((r) => r.above !== null);
  const aboveCount = withConfusers.filter((r) => r.above).length;
  const noMatchShown = corpus.noMatch.filter((m) =>
    recommend(post(m.board, m.id), corpus, vectors, variant).some((c) => c.score >= RECOMMENDATION_MIN_AI_SIMILARITY),
  ).length;
  return {
    variant,
    overall: metrics(rows.map((r) => r.rank)),
    lostToFound: metrics(rows.filter((r) => r.direction === "lost_to_found").map((r) => r.rank)),
    foundToLost: metrics(rows.filter((r) => r.direction === "found_to_lost").map((r) => r.rank)),
    byBatch: group("batch"),
    byDifficulty: group("difficulty"),
    confuserAboveAnswer: { lists: withConfusers.length, above: aboveCount, rate: withConfusers.length ? r3(aboveCount / withConfusers.length) : 0 },
    shownRecall: rows.length ? r3(rows.filter((r) => r.shown).length / rows.length) : 0,
    noMatchShownRate: corpus.noMatch.length ? r3(noMatchShown / corpus.noMatch.length) : 0,
    ranks: rows.map(({ pairId, direction, rank }) => ({ pairId, direction, rank })),
  };
}

// 두 변형의 쌍별 순위 차이: 좋아진 쌍·나빠진 쌍을 그대로 보여 준다(평균에 가려진
// 회귀를 놓치지 않도록).
export function rankChanges(before: VariantResult, after: VariantResult) {
  const key = (r: { pairId: string; direction: string }) => `${r.pairId}:${r.direction}`;
  const beforeRank = new Map(before.ranks.map((r) => [key(r), r.rank]));
  const worse: string[] = [];
  const better: string[] = [];
  for (const r of after.ranks) {
    const b = beforeRank.get(key(r)) ?? null;
    const norm = (x: number | null) => x ?? Number.POSITIVE_INFINITY;
    if (norm(r.rank) > norm(b)) worse.push(`${key(r)} ${b ?? "-"}→${r.rank ?? "-"}`);
    else if (norm(r.rank) < norm(b)) better.push(`${key(r)} ${b ?? "-"}→${r.rank ?? "-"}`);
  }
  return { better, worse };
}
