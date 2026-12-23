import { describe, expect, it, vi } from "vitest";

import { searchDemandReportOf, type SearchDemandReport, type TermDemand } from "./searchDemandReport";

const { loadSearchDemand } = vi.hoisted(() => ({ loadSearchDemand: vi.fn() }));
vi.mock("./searchDemandReport", async (importOriginal) => ({ ...(await importOriginal<typeof import("./searchDemandReport")>()), loadSearchDemand }));

const { loadUnmetDemandDigest, unmetDemandDigestOf } = await import("./unmetDemandDigest");

const term = (board: TermDemand["board"], t: string, zero: number): TermDemand => ({ board, term: t, searches: zero + 2, exact: zero + 1, zero, zeroRate: zero / (zero + 1) });
const report = (unmet: TermDemand[], since: string | null = "2026-12-01", termsFrom: string | null = "2026-12-10"): SearchDemandReport => ({
  since, termsFrom, boards: [], terms: [], unmet, hidden: 0,
});

describe("unmetDemandDigestOf", () => {
  it("adds found and all-board misses per term, leaves out lost-board searches, and keeps the top five", () => {
    const digest = unmetDemandDigestOf(
      report([
        term("found", "에어팟", 4),
        term("all", "에어팟", 3),
        term("lost", "지갑", 20),
        term("found", "우산", 5),
        term("all", "학생증", 3),
        term("found", "검정 지갑", 3),
        term("found", "텀블러", 3),
        term("found", "노트북", 3),
      ]),
      "2026-12-10",
      "2026-12-16",
    );
    expect(digest).toEqual({
      from: "2026-12-10",
      to: "2026-12-16",
      measured: true,
      items: [
        { term: "에어팟", zero: 7 },
        { term: "우산", zero: 5 },
        { term: "검정 지갑", zero: 3 },
        { term: "노트북", zero: 3 },
        { term: "텀블러", zero: 3 },
      ],
    });
  });

  it("reports not measured when the counters have no data for the range", () => {
    expect(unmetDemandDigestOf(report([], null, null), "2026-12-10", "2026-12-16").measured).toBe(false);
    expect(unmetDemandDigestOf(report([], "2026-12-01", null), "2026-12-10", "2026-12-16").measured).toBe(false);
  });

  it("only ever sees terms the report already let through (vocabulary, three or more misses)", () => {
    // A non-vocabulary term and a two-miss term never reach `unmet`.
    const real = searchDemandReportOf(
      [
        ["search.term.v1.found.z.홍길동", 9],
        ["search.term.v1.found.n.홍길동", 9],
        ["search.term.v1.found.z.우산", 2],
        ["search.term.v1.found.n.우산", 2],
        ["search.term.v1.all.z.에어팟", 3],
        ["search.term.v1.all.n.에어팟", 3],
      ],
      { since: "2026-12-01", termsFrom: "2026-12-10" },
    );
    expect(unmetDemandDigestOf(real, "2026-12-10", "2026-12-16").items).toEqual([{ term: "에어팟", zero: 3 }]);
  });
});

describe("loadUnmetDemandDigest", () => {
  it("reads the last seven KST days including today", async () => {
    loadSearchDemand.mockResolvedValueOnce(report([term("found", "우산", 3)]));
    // 2026-12-16 23:30 KST
    const digest = await loadUnmetDemandDigest(new Date("2026-12-16T14:30:00Z"));
    expect(loadSearchDemand).toHaveBeenCalledWith("2026-12-10", "2026-12-17", "2026-12-16", { limit: Number.POSITIVE_INFINITY });
    expect(digest.items).toEqual([{ term: "우산", zero: 3 }]);
  });
});
