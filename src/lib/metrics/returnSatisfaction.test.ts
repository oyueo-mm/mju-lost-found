import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  postReturn: { findMany: vi.fn() },
  lostPost: { findMany: vi.fn() },
  foundPost: { findMany: vi.fn() },
  activityDay: { findMany: vi.fn() },
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: db }));

import { activityActor } from "./record";
import { durationBucket, loadSatisfactionPoints, satisfactionReportOf, SATISFACTION_MIN_ROW, suppressedBuckets, type SatisfactionPoint } from "./returnSatisfaction";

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
    // the single finder is hidden, and so is the owner cell: shown, it would
    // give the finder's answer as (overall - owners)
    expect(report.bySide).toEqual([
      { bucket: "owner", n: null, counts: null },
      { bucket: "finder", n: null, counts: null },
    ]);
    expect(report.byCategory).toEqual([
      { bucket: "우산", n: null, counts: null },
      { bucket: "지갑", n: null, counts: null },
    ]);
    expect(JSON.stringify(report)).not.toMatch(/userId|postId|returnId|actor/);
  });

  it("secondary suppression: hides the smallest shown cell until the hidden cells hold at least MIN_ROW answers", () => {
    expect([...suppressedBuckets(new Map([["a", 20], ["b", 3]]))].sort()).toEqual(["a", "b"]);
    expect([...suppressedBuckets(new Map([["a", 20], ["b", 6], ["c", 3]]))].sort()).toEqual(["b", "c"]);
    expect([...suppressedBuckets(new Map([["a", 20], ["b", 2], ["c", 3]]))].sort()).toEqual(["b", "c"]);
    expect([...suppressedBuckets(new Map([["a", 20], ["b", 5]]))]).toEqual([]);
    expect([...suppressedBuckets(new Map([["a", 4]]))]).toEqual(["a"]);
  });

  // Regression for the differencing attack found in review: 20 owners, 3
  // finders, and a fully shown recommendation table. Overall minus the owner
  // row must not rebuild the 3 finders' answers -- or any group under MIN_ROW.
  it("no group under MIN_ROW can be rebuilt by subtracting shown cells from another table", () => {
    const owners = Array.from({ length: 20 }, (_, i) => point({ side: "owner", rating: i < 12 ? "good" : "okay", viaRecommendation: i % 2 === 0, category: i < 10 ? "지갑" : "카드" }));
    const finders = Array.from({ length: 3 }, (_, i) => point({ side: "finder", rating: "bad", viaRecommendation: i === 0, category: i === 0 ? "노트북" : "지갑" }));
    const report = satisfactionReportOf([...owners, ...finders]);

    const tables = [report.bySide, report.byDuration, report.byCategory, report.byRoute, report.byRecommendation, report.byRevisit];
    for (const t of tables) {
      // no hidden row exposes its size
      for (const r of t) if (r.counts === null) expect(r.n).toBeNull();
      // what the hidden rows hold together (= total - shown n) is 0 or at least MIN_ROW
      const shown = t.reduce((s, r) => s + (r.n ?? 0), 0);
      const hiddenTotal = report.total - shown;
      expect(hiddenTotal === 0 || hiddenTotal >= SATISFACTION_MIN_ROW).toBe(true);
    }
    expect(report.bySide.every((r) => r.counts === null)).toBe(true);
    expect(report.byCategory.find((r) => r.bucket === "노트북")).toEqual({ bucket: "노트북", n: null, counts: null });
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
