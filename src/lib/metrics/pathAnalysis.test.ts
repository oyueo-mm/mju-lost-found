import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ findFirst: vi.fn(), groupBy: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { metricDaily: db } }));

import { loadFunnelSteps, loadTransitions } from "./pathAnalysis";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("path analysis loaders", () => {
  it("reads steps, entries and end screens only from the first day with steps", async () => {
    db.findFirst.mockResolvedValue({ day: new Date("2026-12-12T00:00:00Z") });
    db.groupBy.mockResolvedValue([
      { metric: "audience_v3.visit.step.home.search", _sum: { value: 3 } },
      { metric: "audience_v3.visit.start.page.home", _sum: { value: 4 } },
      { metric: "audience_v3.visit.flow.exit.search.mobile", _sum: { value: 2 } },
    ]);
    const report = await loadTransitions("2026-12-01", "2026-12-15");
    expect(report.since).toBe("2026-12-12");
    expect(report.steps).toBe(3);
    const where = db.groupBy.mock.calls[0][0].where;
    expect(where.day.gte.toISOString().slice(0, 10)).toBe("2026-12-12");
    expect(where.day.lt.toISOString().slice(0, 10)).toBe("2026-12-15");
    expect(where.OR.map((o: { metric: { startsWith: string } }) => o.metric.startsWith)).toEqual([
      "audience_v3.visit.step.",
      "audience_v3.visit.start.page.",
      "audience_v3.visit.flow.exit.",
    ]);
  });

  it("does not query a range that ends before collection began, and reads an unreachable DB as not measured", async () => {
    db.findFirst.mockResolvedValue({ day: new Date("2026-12-12T00:00:00Z") });
    expect((await loadTransitions("2026-12-01", "2026-12-12")).steps).toBe(0);
    expect(db.groupBy).not.toHaveBeenCalled();
    db.findFirst.mockRejectedValue(new Error("offline"));
    expect(await loadTransitions("2026-12-01", "2026-12-15")).toEqual({ since: null, steps: 0, pairs: [], screens: [] });
    db.groupBy.mockRejectedValue(new Error("offline"));
    expect((await loadFunnelSteps("2026-12-01", "2026-12-15")).every((c) => c.stages.every((s) => s.count === 0))).toBe(true);
  });

  it("sums funnel counters for the range", async () => {
    db.groupBy.mockResolvedValue([
      { metric: "post_funnel.v1.found.guest.enter", _sum: { value: 5 } },
      { metric: "post_funnel.v1.found.guest.start", _sum: { value: null } },
    ]);
    const columns = await loadFunnelSteps("2026-12-01", "2026-12-15");
    expect(columns.find((c) => c.board === "found" && c.cohort === "guest")!.stages[0].count).toBe(5);
    expect(db.groupBy.mock.calls[0][0].where.OR).toEqual([{ metric: { startsWith: "post_funnel.v1." } }]);
  });
});
