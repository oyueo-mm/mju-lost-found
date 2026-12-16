import { describe, expect, it } from "vitest";

import { aiSimilarity, AI_SIMILARITY_SCALE_ID } from "@/lib/ai/rankFusion";
import {
  proximityAdjustment,
  rankRecommendationCandidates,
  RECOMMENDATION_POOL_K,
  RECOMMENDATION_PROXIMITY_WEIGHTS,
  RECOMMENDATION_RANKING_ID,
  RECOMMENDATION_TOP_K,
  type ProximityWeights,
} from "./ranking";

const W: ProximityWeights = { differentCampus: -0.1, withinWindow: 0.03, windowDays: 7 };
const at = (campus: string | null, eventDate: string | null) => ({ campus, eventDate });
const d3 = (text: number) => aiSimilarity(text, null)!.score;

describe("proximityAdjustment (M-6)", () => {
  it("penalizes a different campus and adds nothing for the same campus with unknown dates", () => {
    expect(proximityAdjustment(at("인문캠퍼스", null), at("자연캠퍼스", null), W)).toBe(-0.1);
    expect(proximityAdjustment(at("인문캠퍼스", null), at("인문캠퍼스", null), W)).toBe(0);
  });

  it("gives the full date bonus on the same day or the day before, decaying to 0 after the window", () => {
    const lost = at("인문캠퍼스", "2026-12-10");
    expect(proximityAdjustment(lost, at("인문캠퍼스", "2026-12-10"), W)).toBeCloseTo(0.03);
    expect(proximityAdjustment(lost, at("인문캠퍼스", "2026-12-09"), W)).toBeCloseTo(0.03);
    expect(proximityAdjustment(lost, at("인문캠퍼스", "2026-12-14"), W)).toBeCloseTo(0.03 * (1 - 4 / 8));
    expect(proximityAdjustment(lost, at("인문캠퍼스", "2026-12-17"), W)).toBeCloseTo(0.03 * (1 - 7 / 8));
    expect(proximityAdjustment(lost, at("인문캠퍼스", "2026-12-18"), W)).toBe(0);
  });

  it("never penalizes a found date earlier than the lost date (the loser may notice late)", () => {
    expect(proximityAdjustment(at("인문캠퍼스", "2026-12-10"), at("인문캠퍼스", "2026-12-01"), W)).toBe(0);
  });

  it("ignores a missing campus or a malformed date", () => {
    expect(proximityAdjustment(at(null, "2026-12-10"), at("자연캠퍼스", "x"), W)).toBe(0);
  });
});

describe("rankRecommendationCandidates", () => {
  const candidates = [
    { id: 1, text: 0.72, image: null, context: at("자연캠퍼스", "2026-12-10") },
    { id: 2, text: 0.7, image: null, context: at("인문캠퍼스", "2026-12-11") },
    { id: 3, text: 0.4, image: null, context: at("인문캠퍼스", "2026-12-10") },
  ];

  it("keeps the D3 order without weights or a source context", () => {
    expect(rankRecommendationCandidates("lost", null, candidates, W).map((c) => c.id)).toEqual([1, 2, 3]);
    expect(rankRecommendationCandidates("lost", at("인문캠퍼스", "2026-12-10"), candidates, null).map((c) => c.id)).toEqual([1, 2, 3]);
  });

  it("reorders by proximity but returns plain D3 scores", () => {
    const ranked = rankRecommendationCandidates("lost", at("인문캠퍼스", "2026-12-10"), candidates, W);
    expect(ranked).toEqual([
      { id: 2, score: d3(0.7) },
      { id: 1, score: d3(0.72) },
      { id: 3, score: d3(0.4) },
    ]);
  });

  it("reads the date gap in the lost→found direction for a found source too", () => {
    // Found on 12-10; candidate lost posts: lost 12-09 (found the next day,
    // bonus) vs lost 12-20 (found 10 days *before* the loss, no bonus).
    const lostCandidates = [
      { id: 7, text: 0.705, image: null, context: at("인문캠퍼스", "2026-12-20") },
      { id: 8, text: 0.7, image: null, context: at("인문캠퍼스", "2026-12-09") },
    ];
    expect(rankRecommendationCandidates("found", at("인문캠퍼스", "2026-12-10"), lostCandidates, W).map((c) => c.id)).toEqual([8, 7]);
  });

  it("cuts to topK after reordering", () => {
    expect(rankRecommendationCandidates("lost", at("인문캠퍼스", "2026-12-10"), candidates, W, 1).map((c) => c.id)).toEqual([2]);
  });
});

describe("adopted settings", () => {
  it("are the M-1 measured values and change the cache id", () => {
    expect(RECOMMENDATION_PROXIMITY_WEIGHTS).toEqual(W);
    expect(RECOMMENDATION_POOL_K).toBeGreaterThan(RECOMMENDATION_TOP_K);
    expect(RECOMMENDATION_RANKING_ID.startsWith(AI_SIMILARITY_SCALE_ID)).toBe(true);
    expect(RECOMMENDATION_RANKING_ID).not.toBe(AI_SIMILARITY_SCALE_ID);
  });
});
