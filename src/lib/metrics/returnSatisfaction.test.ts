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
    // hidden categories fold into one unnamed row: no category name is listed
    expect(report.byCategory).toEqual([{ bucket: null, n: null, counts: null }]);
    expect(JSON.stringify(report.byCategory)).not.toMatch(/우산|지갑/);
    expect(JSON.stringify(report)).not.toMatch(/userId|postId|returnId|actor/);
  });

  it("a category spelled like a marker is an ordinary category, apart from the folded row", () => {
    const named = Array.from({ length: 6 }, () => point({ category: "_hidden" }));
    const rare = Array.from({ length: SATISFACTION_MIN_ROW }, (_, i) => point({ category: `희귀${i}` }));
    const { byCategory } = satisfactionReportOf([...named, ...rare]);
    expect(byCategory.map((r) => [r.bucket, r.n])).toEqual([["_hidden", 6], [null, null]]);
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
    // the lone 노트북 is not named anywhere; it sits in the folded hidden row
    expect(report.byCategory.some((r) => r.bucket === "노트북")).toBe(false);
    expect(report.byCategory.at(-1)).toEqual({ bucket: null, n: null, counts: null });
  });

  // Reproduction from the re-review of 5c6e306: "등록 당일" 12 - "휴대폰" 10 in
  // another table gave the 2 hidden 노트북 answers.
  it("cross-table: a shown cell minus another table's shown cells inside it cannot leave 1..4 answers", () => {
    const phones = Array.from({ length: 10 }, (_, i) => point({ duration: "same_day", category: "휴대폰", rating: i < 7 ? "good" : "okay" }));
    const laptops = Array.from({ length: 2 }, () => point({ duration: "same_day", category: "노트북", rating: "bad" }));
    const wallets = Array.from({ length: 6 }, () => point({ duration: "d4_7", category: "지갑" }));
    const report = satisfactionReportOf([...phones, ...laptops, ...wallets]);
    const sameDay = report.byDuration.find((r) => r.bucket === "same_day");
    // a hidden category is folded away, so "shown" means a named row with counts
    const phoneShown = report.byCategory.some((r) => r.bucket === "휴대폰" && r.counts !== null);
    // not both shown: one of the two tables is hidden whole
    expect(sameDay?.counts != null && phoneShown).toBe(false);
    expect(report.byCategory.every((r) => r.n === null) || report.byDuration.every((r) => r.n === null)).toBe(true);
  });

  // Second reproduction (re-review of 601dd20): several cells on one side --
  // "등록 당일" + "1~3일" - "휴대폰" = the 2 hidden 노트북.
  it("cross-table: a union of cells minus another table's cells inside it cannot leave 1..4 answers", () => {
    // the reviewer's probe: every category cell has 5+, yet
    // ("등록 당일" 6 + "1~3일" 6) - "휴대폰" 10 = the 지갑·가방 answers
    const n = (k: number, over: Partial<SatisfactionPoint>) => Array.from({ length: k }, () => point(over));
    const pts = [
      ...n(5, { category: "휴대폰", duration: "same_day", rating: "good" }),
      ...n(5, { category: "휴대폰", duration: "d1_3", rating: "good" }),
      ...n(1, { category: "지갑", duration: "same_day", rating: "bad" }),
      ...n(5, { category: "지갑", duration: "d4_7" }),
      ...n(5, { category: "우산", duration: "d4_7" }),
      ...n(1, { category: "가방", duration: "d1_3", rating: "bad" }),
      ...n(5, { category: "가방", duration: "d8_plus" }),
      ...n(5, { category: "열쇠", duration: "d8_plus" }),
    ];
    const report = satisfactionReportOf(pts);
    const shownDur = report.byDuration.filter((r) => r.n !== null).map((r) => r.bucket);
    const phoneShown = report.byCategory.some((r) => r.bucket === "휴대폰" && r.n !== null);
    expect(phoneShown && shownDur.includes("same_day") && shownDur.includes("d1_3")).toBe(false);
    // and the audit itself sees no small overlap left
    expect(report.byCategory.every((r) => r.n === null) || report.byDuration.every((r) => r.n === null)).toBe(true);
  });

  // Property test against an independent brute-force reader: for every pair
  // of tables, every known group of one and every union of known groups of
  // the other that lies inside it, the remainder is 0 or at least MIN_ROW.
  it("cross-table property: random data never lets a reader isolate 1..4 answers with one table pair", () => {
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    const pick = <T,>(xs: readonly T[]) => xs[rnd(xs.length)];
    // skewed picks (small rare cells) and, every other run, columns that follow
    // the category -- the shapes where differencing finds small groups
    const skew = <T,>(xs: readonly T[]) => xs[Math.min(rnd(xs.length), rnd(xs.length), rnd(xs.length))];
    const CATS = ["지갑", "휴대폰", "노트북", "우산", "카드"];
    const DURS = ["same_day", "d1_3", "d4_7", "d8_plus"] as const;
    // anchor: the reader does catch the reviewer's probe on the 601dd20 audit
    // (checked by swapping that version in); here it must pass
    {
      const n = (k: number, over: Partial<SatisfactionPoint>) => Array.from({ length: k }, () => point(over));
      checkReader([
        ...n(5, { category: "휴대폰", duration: "same_day", rating: "good" }),
        ...n(5, { category: "휴대폰", duration: "d1_3", rating: "good" }),
        ...n(1, { category: "지갑", duration: "same_day", rating: "bad" }),
        ...n(5, { category: "지갑", duration: "d4_7" }),
        ...n(5, { category: "우산", duration: "d4_7" }),
        ...n(1, { category: "가방", duration: "d1_3", rating: "bad" }),
        ...n(5, { category: "가방", duration: "d8_plus" }),
        ...n(5, { category: "열쇠", duration: "d8_plus" }),
      ]);
    }
    for (let run = 0; run < 600; run++) {
      // every third run: blocks of 5-8 identical answers plus 1-3 strays --
      // the shape of the reviewer's probe (all cells 5+, strays recoverable)
      if (run % 3 === 2) {
        // blocks share every column but one or two; a stray takes one block's
        // answers with one column borrowed from another block
        const bases = Array.from({ length: 3 + rnd(4) }, () => {
          const b = point({ category: pick(CATS), duration: pick(DURS) });
          return rnd(3) === 0 ? { ...b, revisit: pick(["no", "yes", "pending"] as const) } : b;
        });
        const cols = ["category", "duration", "revisit"] as const;
        const pts = [
          ...bases.flatMap((base) => Array.from({ length: 5 + rnd(4) }, () => ({ ...base, rating: pick(["good", "okay", "bad"] as const) }))),
          ...Array.from({ length: 1 + rnd(3) }, () => {
            const col = pick(cols);
            return { ...pick(bases), [col]: pick(bases)[col], rating: pick(["good", "okay", "bad"] as const) } as SatisfactionPoint;
          }),
        ];
        checkReader(pts);
        continue;
      }
      const linked = run % 3 === 1;
      const pts = Array.from({ length: 3 + rnd(60) }, () => {
        const category = skew(CATS);
        const ci = CATS.indexOf(category);
        return point({
          side: skew(["owner", "finder"] as const),
          rating: pick(["good", "okay", "bad"] as const),
          duration: linked && rnd(4) > 0 ? DURS[ci % 4] : skew(DURS),
          category,
          route: linked && rnd(4) > 0 ? (ci < 2 ? "institution" : "person") : skew(["person", "institution"] as const),
          viaRecommendation: linked && rnd(4) > 0 ? ci === 2 : rnd(3) === 0,
          revisit: skew(["no", "yes", "pending"] as const),
        });
      });
      checkReader(pts);
    }

    function checkReader(pts: SatisfactionPoint[]) {
      const report = satisfactionReportOf(pts);
      const keys: [keyof typeof report, (p: SatisfactionPoint) => string][] = [
        ["bySide", (p) => p.side],
        ["byDuration", (p) => p.duration],
        ["byCategory", (p) => p.category],
        ["byRoute", (p) => p.route],
        ["byRecommendation", (p) => (p.viaRecommendation ? "yes" : "no")],
        ["byRevisit", (p) => p.revisit],
      ];
      // what a reader can know per table, rebuilt from the report alone plus the points
      const known = keys.map(([name, key]) => {
        const rows = report[name] as { bucket: string; n: number | null }[];
        const shown = rows.filter((r) => r.n !== null).map((r) => pts.flatMap((p, i) => (key(p) === r.bucket ? [i] : [])));
        // hidden = every answer not in a shown row (hidden categories are folded into one unnamed row)
        const rest = pts.flatMap((p, i) => (rows.some((r) => r.n !== null && r.bucket === key(p)) ? [] : [i]));
        return rest.length ? [...shown, rest] : shown;
      });
      // under MIN_ROW answers nothing is shown at all (checked below)
      if (pts.length >= SATISFACTION_MIN_ROW) for (let a = 0; a < known.length; a++)
        for (let b = 0; b < known.length; b++) {
          if (a === b) continue;
          // any union of A's known groups minus any union of B's known groups
          // lying wholly inside it (several cells on both sides, review of 601dd20)
          const A = known[a];
          const B = known[b];
          for (let ma = 1; ma < 1 << A.length; ma++) {
            const g = new Set(A.filter((_, j) => ma & (1 << j)).flat());
            for (let mb = 1; mb < 1 << B.length; mb++) {
              const h = B.filter((_, j) => mb & (1 << j)).flat();
              if (!h.every((i) => g.has(i))) continue;
              const left = g.size - h.length;
              expect(left === 0 || left >= SATISFACTION_MIN_ROW, `tables ${a}-${b}: ${g.size} - ${h.length}`).toBe(true);
            }
            // and an overlap: G + H - everything, when G and H together cover all
            for (let mb = 1; mb < 1 << B.length; mb++) {
              const h = new Set(B.filter((_, j) => mb & (1 << j)).flat());
              if (new Set([...g, ...h]).size !== pts.length) continue;
              const both = [...g].filter((i) => h.has(i)).length;
              expect(both === 0 || both >= SATISFACTION_MIN_ROW, `tables ${a}-${b}: overlap ${both}`).toBe(true);
            }
          }
        }
      // and the within-table guarantee still holds (under MIN_ROW answers in
      // all, every cell of every table is hidden: nothing to subtract from)
      for (const [name] of keys) {
        const shown = (report[name] as { n: number | null }[]).reduce((s, r) => s + (r.n ?? 0), 0);
        const hiddenTotal = pts.length - shown;
        if (pts.length < SATISFACTION_MIN_ROW) expect(shown).toBe(0);
        else expect(hiddenTotal === 0 || hiddenTotal >= SATISFACTION_MIN_ROW).toBe(true);
      }
    }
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
