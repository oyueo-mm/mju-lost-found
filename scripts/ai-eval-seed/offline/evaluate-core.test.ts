import { describe, expect, it } from "vitest";

import { loadCorpus, type Corpus, type CorpusPost } from "./corpus";
import { cosine, evaluateVariant, metrics, rankChanges, type Vectors } from "./evaluate-core";

const DAY = 86_400_000;
const T0 = Date.parse("2026-09-29T12:00:00+09:00");

function post(board: "lost" | "found", id: number, campus: string, daysAgo: number, role: CorpusPost["role"] = "answer"): CorpusPost {
  return { key: `${board}:${id}`, board, id, role, batch: "t", title: `${board}${id}`, description: "", category: "기타", campus, location: null, createdAt: T0, eventAt: T0 - daysAgo * DAY, image: null };
}

// 분실 1 ↔ 습득 10 이 정답. 습득 11 은 텍스트가 조금 더 가깝지만 다른 캠퍼스의 혼동 글.
const corpus: Corpus = {
  posts: [post("lost", 1, "인문캠퍼스", 1), post("found", 10, "인문캠퍼스", 1), post("found", 11, "자연캠퍼스", 1, "hardNegative"), post("lost", 2, "인문캠퍼스", 3, "noMatch")],
  pairs: [{ pairId: "T1", batch: "t", difficulty: "hard", lost: 1, found: 10, confusers: { lost: [], found: [11] } }],
  noMatch: [{ noMatchId: "M1", board: "lost", id: 2, proximity: null }],
  summary: {},
};
const vectors: Vectors = {
  "lost:1": { text: [1, 0], image: null },
  "found:10": { text: [0.9, 0.436], image: null },
  "found:11": { text: [0.92, 0.39], image: null },
  "lost:2": { text: [0, 1], image: null },
};

describe("loadCorpus", () => {
  it("rebuilds every ground-truth post from the seed specs (titles and images checked inside)", () => {
    const real = loadCorpus();
    expect(real.posts).toHaveLength(249);
    expect(real.pairs).toHaveLength(56);
    expect(real.noMatch).toHaveLength(50);
    expect(real.posts.filter((p) => p.image)).toHaveLength(84);
  });
});

describe("offline benchmark core", () => {
  it("computes cosine and rank metrics", () => {
    expect(cosine([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 1])).toBeCloseTo(0);
    expect(metrics([1, 2, null, 5])).toEqual({ n: 4, top1: 0.25, recall3: 0.5, recall5: 0.75, mrr: 0.425 });
  });

  it("reproduces the D3 order and measures what the proximity rule changes", () => {
    const base = evaluateVariant(corpus, vectors, { name: "base", poolK: 5, weights: null });
    const prox = evaluateVariant(corpus, vectors, { name: "prox", poolK: 5, weights: { differentCampus: -0.1, withinWindow: 0.03, windowDays: 7 } });

    expect(base.ranks.find((r) => r.direction === "lost_to_found")!.rank).toBe(2);
    expect(base.confuserAboveAnswer).toEqual({ lists: 1, above: 1, rate: 1 });
    expect(prox.ranks.find((r) => r.direction === "lost_to_found")!.rank).toBe(1);
    expect(prox.confuserAboveAnswer.above).toBe(0);
    expect(rankChanges(base, prox)).toEqual({ better: ["T1:lost_to_found 2→1"], worse: [] });
    // 순서만 바꾸므로 no-match 표시율은 같다.
    expect(prox.noMatchShownRate).toBe(base.noMatchShownRate);
  });
});
