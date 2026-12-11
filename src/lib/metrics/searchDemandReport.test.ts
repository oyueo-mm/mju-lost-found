import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ findFirst: vi.fn(), groupBy: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { metricDaily: db } }));

import { loadSearchDemand, searchDemandReportOf } from "./searchDemandReport";

beforeEach(() => {
  vi.clearAllMocks();
});

const v3 = (metric: string, n: number): [string, number] => [`audience_v3.${metric}`, n];

describe("searchDemandReportOf", () => {
  const report = searchDemandReportOf([
    v3("search.demand.v1.found.all", 20),
    v3("search.demand.v1.found.zero", 6),
    v3("search.demand.v1.found.skip", 2),
    v3("search.demand.v1.found.overflow", 1),
    v3("search.term.v1.found.n.에어팟", 9),
    v3("search.term.v1.found.z.에어팟", 1),
    v3("search.term.v1.found.n.우산", 4),
    v3("search.term.v1.found.z.우산", 4),
    v3("search.term.v1.found.n.홍길동", 2), // below the threshold: never leaves the module
    v3("search.term.v1.found.z.홍길동", 2),
    v3("search.term.v1.lost.n.a.b.c", 3), // dots inside a term
    ["visit.pv.anon", 100],
  ]);

  it("totals each board, with the unfiltered miss rate", () => {
    const found = report.boards.find((b) => b.board === "found")!;
    expect(found).toEqual({ board: "found", searches: 20, zero: 6, skipped: 2, overflow: 1, zeroRate: 0.3 });
    expect(report.boards.find((b) => b.board === "lost")!.zeroRate).toBeNull();
  });

  it("shows only terms searched at least 3 times, most searched first", () => {
    expect(report.terms.map((t) => t.term)).toEqual(["에어팟", "우산", "a.b.c"]);
    expect(JSON.stringify(report)).not.toContain("홍길동");
    expect(report.hidden).toBe(1);
  });

  it("lists unmet demand: terms with at least 3 unfiltered misses, most misses first", () => {
    expect(report.unmet).toEqual([{ board: "found", term: "우산", searches: 4, zero: 4, zeroRate: 1 }]);
  });
});

describe("loadSearchDemand", () => {
  it("reads term totals only from days still kept, board totals for the whole range", async () => {
    db.findFirst.mockResolvedValue({ day: new Date("2026-09-01T00:00:00Z") });
    db.groupBy.mockResolvedValue([]);
    const report = await loadSearchDemand("2026-08-01", "2026-12-12", "2026-12-11");
    expect(report.since).toBe("2026-09-01");
    expect(report.termsFrom).toBe("2026-09-12"); // 90 days before today
    const [boards, terms] = db.groupBy.mock.calls.map((c) => c[0].where);
    expect(boards.day.gte.toISOString().slice(0, 10)).toBe("2026-08-01");
    expect(boards.metric).toEqual({ startsWith: "audience_v3.search.demand.v1." });
    expect(terms.day.gte.toISOString().slice(0, 10)).toBe("2026-09-12");
    expect(terms.metric).toEqual({ startsWith: "audience_v3.search.term.v1." });
  });

  it("is not measured before collection or when the DB is unreachable", async () => {
    db.findFirst.mockResolvedValue(null);
    expect((await loadSearchDemand("2026-12-01", "2026-12-12", "2026-12-11")).since).toBeNull();
    expect(db.groupBy).not.toHaveBeenCalled();
    db.findFirst.mockRejectedValue(new Error("offline"));
    const empty = await loadSearchDemand("2026-12-01", "2026-12-12", "2026-12-11");
    expect(empty.terms).toEqual([]);
    expect(empty.boards.every((b) => b.searches === 0)).toBe(true);
  });
});
