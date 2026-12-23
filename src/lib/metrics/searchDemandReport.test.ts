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
    v3("search.demand.v1.found.partial", 3),
    v3("search.demand.v1.found.other", 2),
    v3("search.demand.v1.found.otherzero", 1),
    v3("search.demand.v1.found.overflow", 1),
    v3("search.term.v1.found.n.에어팟", 9),
    v3("search.term.v1.found.z.에어팟", 1),
    v3("search.term.v1.found.n.우산", 4),
    v3("search.term.v1.found.z.우산", 4),
    v3("search.term.v1.found.p.우산", 2),
    v3("search.term.v1.lost.p.학생증", 3), // only reduced searches: no miss rate
    v3("search.term.v1.found.n.검정 지갑", 2), // below the threshold: never leaves the module
    v3("search.term.v1.found.n.홍길동", 5), // not vocabulary (a row not written by searchTerm): never shown
    v3("search.term.v1.found.z.홍길동", 5),
    v3("search.term.v1.lost.n.a.b.c", 3),
    ["visit.pv.anon", 100],
  ]);

  it("totals each board, with the unfiltered miss rate", () => {
    const found = report.boards.find((b) => b.board === "found")!;
    expect(found).toEqual({ board: "found", searches: 20, zero: 6, zeroRate: 0.3, partial: 3, other: 2, otherZero: 1, overflow: 1 });
    expect(report.boards.find((b) => b.board === "lost")!.zeroRate).toBeNull();
  });

  it("shows only vocabulary terms searched at least 3 times, most searched first", () => {
    expect(report.terms).toEqual([
      { board: "found", term: "에어팟", searches: 9, exact: 9, zero: 1, zeroRate: 1 / 9 },
      { board: "found", term: "우산", searches: 6, exact: 4, zero: 4, zeroRate: 1 },
      { board: "lost", term: "학생증", searches: 3, exact: 0, zero: 0, zeroRate: null },
    ]);
    expect(JSON.stringify(report)).not.toMatch(/홍길동|a\.b\.c|검정 지갑/);
    expect(report.hidden).toBe(1);
  });

  it("lists unmet demand: terms with at least 3 unfiltered misses, most misses first", () => {
    expect(report.unmet.map((t) => t.term)).toEqual(["우산"]);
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

  it("keeps the admin top 50 by default and lets a caller lift the cap (S-4: found words behind 50 lost ones)", async () => {
    db.findFirst.mockResolvedValue({ day: new Date("2026-12-01T00:00:00Z") });
    // 50 lost-board misses of 9 each (vocabulary word + one short number) outrank one found-board miss of 3
    const lostTerms = Array.from({ length: 50 }, (_, i) => `지갑 ${i + 1}`);
    const rows = lostTerms.flatMap((t) => [
      { metric: `audience_v3.search.term.v1.lost.n.${t}`, _sum: { value: 9 } },
      { metric: `audience_v3.search.term.v1.lost.z.${t}`, _sum: { value: 9 } },
    ]);
    rows.push({ metric: "audience_v3.search.term.v1.found.n.텀블러", _sum: { value: 3 } }, { metric: "audience_v3.search.term.v1.found.z.텀블러", _sum: { value: 3 } });
    db.groupBy.mockImplementation(async ({ where }) => (where.metric.startsWith.includes("search.term") ? rows : []));
    const capped = await loadSearchDemand("2026-12-10", "2026-12-17", "2026-12-16");
    expect(capped.unmet).toHaveLength(50);
    expect(capped.unmet.every((t) => t.board === "lost")).toBe(true);
    const all = await loadSearchDemand("2026-12-10", "2026-12-17", "2026-12-16", { limit: Number.POSITIVE_INFINITY });
    expect(all.unmet.some((t) => t.board === "found" && t.term === "텀블러")).toBe(true);
    expect(all.unmet.length).toBeGreaterThan(capped.unmet.length);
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
