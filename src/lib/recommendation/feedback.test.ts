import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  lostPost: { findUnique: vi.fn() },
  foundPost: { findUnique: vi.fn() },
  recommendationFeedback: { upsert: vi.fn(), findMany: vi.fn() },
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: db }));

import { markNotIt, notItCandidateIds } from "./feedback";

beforeEach(() => {
  vi.clearAllMocks();
  db.lostPost.findUnique.mockResolvedValue({ userId: 7, removedAt: null });
  db.foundPost.findUnique.mockResolvedValue({ id: 40 });
});

describe("M-5 markNotIt", () => {
  it("stores only the post pair (no user), for the source post's author", async () => {
    expect(await markNotIt(7, "lost", 1, 40)).toBe("ok");
    expect(db.foundPost.findUnique).toHaveBeenCalledWith({ where: { id: 40 }, select: { id: true } });
    expect(db.recommendationFeedback.upsert).toHaveBeenCalledWith({
      where: { sourceType_sourceId_candidateType_candidateId: { sourceType: "lost", sourceId: 1, candidateType: "found", candidateId: 40 } },
      create: { sourceType: "lost", sourceId: 1, candidateType: "found", candidateId: 40, verdict: "not_it" },
      update: {},
    });
  });

  it("refuses other users, removed sources and missing candidates without writing", async () => {
    expect(await markNotIt(8, "lost", 1, 40)).toBe("forbidden");
    db.lostPost.findUnique.mockResolvedValueOnce({ userId: 7, removedAt: new Date() });
    expect(await markNotIt(7, "lost", 1, 40)).toBe("not_found");
    db.foundPost.findUnique.mockResolvedValueOnce(null);
    expect(await markNotIt(7, "lost", 1, 41)).toBe("not_found");
    expect(db.recommendationFeedback.upsert).not.toHaveBeenCalled();
  });
});

describe("M-5 notItCandidateIds", () => {
  it("returns the hidden candidates of one source post", async () => {
    db.recommendationFeedback.findMany.mockResolvedValue([{ candidateId: 40 }, { candidateId: 41 }]);
    expect(await notItCandidateIds("lost", 1)).toEqual(new Set([40, 41]));
    expect(db.recommendationFeedback.findMany).toHaveBeenCalledWith({ where: { sourceType: "lost", sourceId: 1 }, select: { candidateId: true } });
  });
});
