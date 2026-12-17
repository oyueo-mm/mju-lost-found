import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  postReturn: { findMany: vi.fn() },
  lostPost: { findMany: vi.fn() },
  foundPost: { findMany: vi.fn() },
  activityDay: { findMany: vi.fn() },
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: db }));

import { activityActor } from "./record";
import { durationBucket, loadSatisfactionPoints, satisfactionReportOf, SATISFACTION_MIN_ROW, type SatisfactionPoint } from "./returnSatisfaction";

const point = (over: Partial<SatisfactionPoint> = {}): SatisfactionPoint => ({
  side: "owner",
  rating: "good",
  duration: "d1_3",
  category: "지갑",
  route: "person",
  viaRecommendation: false,
  revisit: "no",
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.lostPost.findMany.mockResolvedValue([]);
  db.foundPost.findMany.mockResolvedValue([]);
  db.activityDay.findMany.mockResolvedValue([]);
});

describe("N-7 durationBucket", () => {
  it("buckets the time from post to return", () => {
    const t = new Date("2026-12-01T00:00:00Z");
    const after = (h: number) => new Date(t.getTime() + h * 3_600_000);
    expect(durationBucket(t, after(5))).toBe("same_day");
    expect(durationBucket(t, after(24))).toBe("d1_3");
    expect(durationBucket(t, after(24 * 4))).toBe("d4_7");
    expect(durationBucket(t, after(24 * 8))).toBe("d8_plus");
  });
});

describe("N-7 satisfactionReportOf", () => {
  it("shows distributions only for cells with enough answers, and no identifiers", () => {
    const points = [...Array(SATISFACTION_MIN_ROW).fill(0).map((_, i) => point({ rating: i < 3 ? "good" : "bad" })), point({ side: "finder", category: "우산" })];
    const report = satisfactionReportOf(points);
    expect(report.total).toBe(SATISFACTION_MIN_ROW + 1);
    expect(report.bySide).toEqual([
      { bucket: "owner", n: 5, counts: { good: 3, okay: 0, bad: 2 } },
      { bucket: "finder", n: 1, counts: null },
    ]);
    expect(report.byCategory[0]).toMatchObject({ bucket: "지갑", n: 5 });
    expect(report.byCategory[1]).toEqual({ bucket: "우산", n: 1, counts: null });
    expect(JSON.stringify(report)).not.toMatch(/userId|postId|returnId|actor/);
  });
});

describe("N-7 loadSatisfactionPoints", () => {
  it("reads only consented ratings and links them to category, duration, route, recommendation and pseudonymous revisits", async () => {
    db.postReturn.findMany.mockResolvedValue([
      {
        postType: "found",
        postId: 9,
        createdAt: new Date("2026-11-03T03:00:00Z"),
        ownerUserId: 1,
        finderUserId: 2,
        ownerRating: "good",
        finderRating: "okay",
        ownerRatingConsentAt: new Date("2026-11-03T04:00:00Z"),
        finderRatingConsentAt: null, // no consent: never used
        chatRoom: { viaRecommendation: true, organizationId: null },
      },
    ]);
    db.foundPost.findMany.mockResolvedValue([{ id: 9, category: "지갑", createdAt: new Date("2026-11-01T03:00:00Z"), organizationId: null, custodyOrganizationId: 4 }]);
    db.activityDay.findMany.mockResolvedValue([{ actor: activityActor(1), day: new Date("2026-11-20T00:00:00Z") }]);

    const points = await loadSatisfactionPoints(new Date("2026-12-17T00:00:00Z"));
    expect(points).toEqual([{ side: "owner", rating: "good", duration: "d1_3", category: "지갑", route: "institution", viaRecommendation: true, revisit: "yes" }]);
    // the query itself asks only for consented ratings of active returns
    expect(db.postReturn.findMany.mock.calls[0][0].where).toEqual({
      revokedAt: null,
      OR: [
        { ownerRating: { not: null }, ownerRatingConsentAt: { not: null } },
        { finderRating: { not: null }, finderRatingConsentAt: { not: null } },
      ],
    });
    // revisits are matched by the pseudonymous mark, never by account id
    expect(db.activityDay.findMany.mock.calls[0][0].where).toEqual({ actor: { in: [activityActor(1)] } });
  });

  it("calls a revisit pending until the window has passed", async () => {
    db.postReturn.findMany.mockResolvedValue([
      { postType: "lost", postId: 3, createdAt: new Date("2026-12-10T03:00:00Z"), ownerUserId: 1, finderUserId: 2, ownerRating: null, finderRating: "bad", ownerRatingConsentAt: null, finderRatingConsentAt: new Date(), chatRoom: null },
    ]);
    db.lostPost.findMany.mockResolvedValue([{ id: 3, category: "우산", createdAt: new Date("2026-12-10T01:00:00Z"), organizationId: null }]);
    expect(await loadSatisfactionPoints(new Date("2026-12-17T00:00:00Z"))).toEqual([
      { side: "finder", rating: "bad", duration: "same_day", category: "우산", route: "person", viaRecommendation: false, revisit: "pending" },
    ]);
  });
});
