import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));

import { buildingReport, OTHER_PLACE, UNKNOWN_PLACE, type BuildingCount } from "./buildings";

describe("N-3 buildingReport", () => {
  const counts: BuildingCount[] = [
    { type: "lost", campus: "인문캠퍼스", location: "종합관 4층", audience: "member", inPeriod: true, n: 2 },
    { type: "found", campus: "인문캠퍼스", location: "종합관(S1)", audience: "internal", inPeriod: false, n: 3 },
    { type: "lost", campus: "인문캠퍼스", location: "버스 안", audience: "member", inPeriod: true, n: 1 },
    { type: "found", campus: "인문캠퍼스", location: null, audience: "unclassified", inPeriod: true, n: 4 },
    { type: "found", campus: "자연캠퍼스", location: "3공 실습실", audience: "member", inPeriod: true, n: 1 },
  ];

  it("groups free-text places into buildings per campus, keeping other/unknown at the end", () => {
    const report = buildingReport(counts);
    const humanities = report.cumulative.all.find((c) => c.campus === "인문캠퍼스")!;
    expect(humanities.rows.map((r) => [r.building, r.lost, r.found])).toEqual([
      ["종합관(S1)", 2, 3],
      [OTHER_PLACE, 1, 0],
      [UNKNOWN_PLACE, 0, 4],
    ]);
    expect(humanities.lost + humanities.found).toBe(10);
    expect(report.cumulative.all.find((c) => c.campus === "자연캠퍼스")!.rows[0].building).toBe("제3공학관(Y19)");
  });

  it("follows the period basis and the author-role scope, and never exposes the raw text", () => {
    const report = buildingReport(counts);
    const period = report.period.all.find((c) => c.campus === "인문캠퍼스")!;
    expect(period.rows.find((r) => r.building === "종합관(S1)")).toEqual({ building: "종합관(S1)", lost: 2, found: 0, total: 2 });
    const internal = report.cumulative.internal.find((c) => c.campus === "인문캠퍼스")!;
    expect(internal.rows).toEqual([{ building: "종합관(S1)", lost: 0, found: 3, total: 3 }]);
    expect(JSON.stringify(report)).not.toContain("버스 안");
  });
});
