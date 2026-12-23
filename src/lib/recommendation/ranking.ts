import { AI_SIMILARITY_SCALE_ID, rankByAiSimilarity, type RankedCandidate } from "@/lib/ai/rankFusion";
import type { CandidateCosines } from "@/lib/ai/vectorSearch";

// 게시글 상세 AI 추천의 순위 계산 중 DB 를 쓰지 않는 부분. 앱
// (recommendation/service.ts)과 오프라인 평가(scripts/ai-eval-seed/offline/
// benchmark.ts, M-1)가 같은 함수를 부르므로, 평가표의 숫자는 화면 순위와 같은
// 계산에서 나온다.

export const RECOMMENDATION_TOP_K = 5;

// 추천 최소 AI 유사도 Phase: a candidate below this D3 score is not shown as
// a recommendation, and a source whose candidates are all below it gets
// the ordinary "추천 없음" empty state (SimilarPostsSection's
// recommend.empty.*). Measured on the 249-post Preview benchmark
// (docs/ai-eval-seed/baseline-d3-249-2026-09-29.md): 0.35 hid the whole list
// for 52% of the no-match posts while dropping 2.8% of correct answers
// that were in the top K. Recommendation-only -- AI 검색's scores sit on a
// lower range (query vs. post cosines run lower than post vs. post), so
// this value must not be reused there.
//
// Applied when reading, not when caching: MatchCandidateCache keeps the
// full D3 ranking, so changing this value needs no cache invalidation.
export const RECOMMENDATION_MIN_AI_SIMILARITY = 0.35;

export function applyRecommendationMinimum(ranking: RankedCandidate[]): RankedCandidate[] {
  return ranking.filter((candidate) => candidate.score >= RECOMMENDATION_MIN_AI_SIMILARITY);
}

// M-6 습득 시각·장소 근접도. 화면의 "AI 유사도"(D3)와 추천 최소값 판정은 바꾸지
// 않고 후보의 *순서*에만 작은 가감점을 더한다. 값은 M-1 오프라인 벤치마크
// 전후 비교로 정했다(docs/ai-eval-seed/offline-m1-m6.md: 249개 Top-1 0.813 →
// 0.830, MRR 0.877 → 0.888, R@5·표시 재현율 그대로, 나빠진 쌍 0). 후보 풀을
// 넓히는 것, 같은 장소 가점, "습득일이 분실일보다 앞섬" 감점도 평가했으나
// 효과가 없거나(풀·같은 장소) 실제 이용에서 위험해(분실을 늦게 알아챈 사람은
// 알아챈 날을 적는다) 넣지 않았다.
export type ProximityContext = {
  campus: string | null;
  // 분실/습득 날짜(KST, "YYYY-MM-DD"). 모르면 null -- 시각 가점 없음.
  eventDate: string | null;
};

export type ProximityWeights = {
  // 두 글의 캠퍼스가 다를 때(인문↔자연, 약 40km 떨어짐).
  differentCampus: number;
  // 습득일이 분실일 전날~windowDays 일 뒤일 때의 가점. 0일(또는 전날)에 최대,
  // windowDays+1 일에 0이 되도록 선형으로 줄어든다.
  withinWindow: number;
  windowDays: number;
};

// 앱이 쓰는 값. null 이면 근접도 미적용(D3 순서 그대로).
export const RECOMMENDATION_PROXIMITY_WEIGHTS: ProximityWeights | null = { differentCampus: -0.1, withinWindow: 0.03, windowDays: 7 };

// 추천 캐시(MatchCandidateCache)에 적는 순위 계산 식별자. D3 척도, 근접도
// 설정, 재정렬 범위를 정하는 최소값이 바뀌면 값이 달라져 이전 캐시 행은 읽을
// 때 자연히 무효(재계산)가 된다. 근접도를 끄면 저장 순위가 D3 순서 그대로라
// 최소값은 읽을 때만 적용되므로(applyRecommendationMinimum) 식별자에 넣지 않는다.
export const RECOMMENDATION_RANKING_ID = RECOMMENDATION_PROXIMITY_WEIGHTS
  ? `${AI_SIMILARITY_SCALE_ID}|m6:campus=${RECOMMENDATION_PROXIMITY_WEIGHTS.differentCampus}:window=${RECOMMENDATION_PROXIMITY_WEIGHTS.withinWindow}/${RECOMMENDATION_PROXIMITY_WEIGHTS.windowDays}:min=${RECOMMENDATION_MIN_AI_SIMILARITY}`
  : AI_SIMILARITY_SCALE_ID;

const DAY_MS = 86_400_000;

function dayIndex(date: string): number | null {
  const ms = Date.parse(`${date}T00:00:00Z`);
  return Number.isNaN(ms) ? null : Math.round(ms / DAY_MS);
}

export function proximityAdjustment(lost: ProximityContext, found: ProximityContext, weights: ProximityWeights): number {
  let adjustment = 0;
  if (lost.campus && found.campus && lost.campus !== found.campus) adjustment += weights.differentCampus;
  const lostDay = lost.eventDate ? dayIndex(lost.eventDate) : null;
  const foundDay = found.eventDate ? dayIndex(found.eventDate) : null;
  if (lostDay !== null && foundDay !== null) {
    const gap = foundDay - lostDay;
    if (gap >= -1 && gap <= weights.windowDays) adjustment += weights.withinWindow * (1 - Math.max(0, gap) / (weights.windowDays + 1));
  }
  return adjustment;
}

export type RecommendationCandidate = CandidateCosines & { context?: ProximityContext };

// 후보 풀(텍스트 top-K ∪ 이미지 top-K)을 정렬해 상위 topK 개를 돌려준다.
// weights 나 source 가 없으면 D3 순서(rankByAiSimilarity) 그대로다. 있으면
// D3 + 근접도 가감점 순으로 정렬하되, 돌려주는 score 는 언제나 가감점 없는
// D3 다(화면 표시·최소값 판정은 그대로).
//
// 순서를 바꾸는 것은 최소값(RECOMMENDATION_MIN_AI_SIMILARITY) 이상인
// 후보끼리뿐이다. 최소값 미만 후보는 언제나 그 뒤에 D3 순서로 붙는다 --
// 그렇지 않으면 캠퍼스·날짜 가점을 받은 최소값 미만 후보들이 상위 topK 를
// 차지해, 읽을 때 최소값으로 걸러진 뒤 보여 줄 수 있던 추천까지 사라진다.
export function rankRecommendationCandidates(
  sourceType: "lost" | "found",
  source: ProximityContext | null,
  candidates: RecommendationCandidate[],
  weights: ProximityWeights | null,
  topK = RECOMMENDATION_TOP_K,
): RankedCandidate[] {
  const ranked = rankByAiSimilarity(candidates);
  if (!weights || !source) return ranked.slice(0, topK);
  const contextById = new Map(candidates.map((c) => [c.id, c.context]));
  const shown = ranked.filter((r) => r.score >= RECOMMENDATION_MIN_AI_SIMILARITY);
  const hidden = ranked.filter((r) => r.score < RECOMMENDATION_MIN_AI_SIMILARITY);
  const reordered = shown
    .map((r, index) => {
      const context = contextById.get(r.id);
      const adjustment = context
        ? sourceType === "lost"
          ? proximityAdjustment(source, context, weights)
          : proximityAdjustment(context, source, weights)
        : 0;
      return { ...r, index, orderScore: r.score + adjustment };
    })
    .sort((a, b) => b.orderScore - a.orderScore || a.index - b.index)
    .map(({ id, score }) => ({ id, score }));
  return [...reordered, ...hidden].slice(0, topK);
}
