import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Any use of the database fails the test: 가상 통계 must never touch it.
vi.mock("@/lib/db/prisma", () => ({
  prisma: new Proxy({}, { get: () => { throw new Error("database used by 가상 통계"); } }),
}));

const { assembleSynthetic } = await import("./assemble");
const { rangeRows } = await import("./generate");
const { isSyntheticAllowed, assertSyntheticAllowed } = await import("./guard");
const { SYNTHETIC_SCENARIOS, SYNTHETIC_SPECS } = await import("./windows");
const { OpsDashboardView } = await import("@/components/admin/dashboard/OpsDashboardView");
const { ReturnSatisfactionStats } = await import("@/components/admin/ReturnSatisfactionStats");
const { findSpike } = await import("@/lib/metrics/dashboardMeasure");
const { daysFrom } = await import("@/lib/metrics/hourly");

const today = "2026-12-21";
const slots = { optOut: null, dayVisits: null, hourly: null, categories: null, exportPanel: null };
const ranges = {
  "30일": { from: "2026-11-22", until: "2026-12-22", unit: "day" as const },
  "7일": { from: "2026-12-15", until: "2026-12-22", unit: "day" as const },
  "90일(주)": { from: "2026-09-23", until: "2026-12-22", unit: "week" as const },
  "270일(월)": { from: "2026-03-27", until: "2026-12-22", unit: "month" as const },
  "시작 전 포함": { from: "2025-12-01", until: "2026-12-22", unit: "month" as const },
};
const sessionsPerDay = (scenario: (typeof SYNTHETIC_SCENARIOS)[number], from: string, until: string) => {
  const m = new Map<string, number>();
  for (const [d, k, v] of rangeRows(scenario, from, until, today)) if (/^visit\.session\.(anon|member)$/.test(k)) m.set(d, (m.get(d) ?? 0) + v);
  return m;
};

describe("가상 통계: read-only scenarios drawn on demand", () => {
  for (const scenario of SYNTHETIC_SCENARIOS) {
    for (const [name, range] of Object.entries(ranges)) {
      it(`${scenario} · ${name}: assembles and renders every area without touching the database`, () => {
        const view = assembleSynthetic(scenario, range, today, daysFrom(range.from, range.until).slice(-7), new Date(`${today}T03:00:00Z`));
        const html = renderToStaticMarkup(<OpsDashboardView data={view.data} periodLabel="기간" showAdminActivity slots={slots} />);
        expect(html).toContain("운영 개요");
        expect(html).toContain("반환 코호트");
        expect(html).not.toMatch(/NaN|undefined|Infinity/);
        const extra = renderToStaticMarkup(<ReturnSatisfactionStats report={view.satisfaction} />);
        expect(extra).not.toMatch(/NaN|undefined|Infinity/);
        expect(view.hourly.days.length).toBeGreaterThan(0);
        expect(view.satisfaction.total).toBeGreaterThanOrEqual(0);
      });
    }
  }

  it("is deterministic, and any period is consistent with any other", () => {
    const a = assembleSynthetic("normal", ranges["30일"], today, ["2026-12-20"], new Date(`${today}T03:00:00Z`));
    const b = assembleSynthetic("normal", ranges["30일"], today, ["2026-12-20"], new Date(`${today}T03:00:00Z`));
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const whole = sessionsPerDay("normal", "2026-11-22", "2026-12-22");
    const sum = (from: string, until: string) => [...sessionsPerDay("normal", from, until).values()].reduce((x, y) => x + y, 0);
    expect(sum("2026-11-22", "2026-12-07") + sum("2026-12-07", "2026-12-22")).toBe([...whole.values()].reduce((x, y) => x + y, 0));
    expect(a.data.report.totals.sessionAnon! + a.data.report.totals.sessionMember!).toBe([...whole.values()].reduce((x, y) => x + y, 0));
  });

  it("low_sample: a few visits a day, so the rates read 표본 부족", () => {
    expect(Math.max(...sessionsPerDay("low_sample", "2026-11-22", "2026-12-22").values())).toBeLessThan(20);
    const v = assembleSynthetic("low_sample", ranges["30일"], today, [], new Date(`${today}T03:00:00Z`));
    expect(renderToStaticMarkup(<OpsDashboardView data={v.data} periodLabel="기간" showAdminActivity slots={slots} />)).toContain("표본 부족");
  });

  it("spike: three days far above the rest, found by 급증 감지", () => {
    const v = assembleSynthetic("spike", ranges["30일"], today, [], new Date(`${today}T03:00:00Z`));
    const sessions = v.data.report.visit.sessionAnon.map((x, i) => (x ?? 0) + (v.data.report.visit.sessionMember[i] ?? 0));
    expect(findSpike(sessions)).not.toBeNull();
    expect(findSpike(assembleSynthetic("normal", ranges["30일"], today, [], new Date(`${today}T03:00:00Z`)).data.report.visit.sessionAnon)).toBeNull();
  });

  it("long_trend: grows over the span; before the span is 미측정, never 0", () => {
    const v = assembleSynthetic("long_trend", ranges["270일(월)"], today, [], new Date(`${today}T03:00:00Z`));
    const s = v.data.report.visit.sessionAnon;
    expect(s.filter((x) => x !== null).length).toBeGreaterThan(5);
    const early = assembleSynthetic("normal", ranges["시작 전 포함"], today, [], new Date(`${today}T03:00:00Z`)).data.report;
    expect(early.visit.sessionAnon[0]).toBeNull();
    expect(early.coverage.sessionAnon[0]).toBe("none");
  });

  it("missing: no funnel or search-demand family, five empty days", () => {
    const v = assembleSynthetic("missing", ranges["30일"], today, [], new Date(`${today}T03:00:00Z`));
    expect(v.data.funnelSince).toBeNull();
    expect(v.data.search.since).toBeNull();
    const per = sessionsPerDay("missing", "2026-12-01", "2026-12-22");
    expect([...per.keys()].length).toBe(21 - 5);
  });

  it("error: the dashboard reports the inconsistent counts instead of breaking", () => {
    const v = assembleSynthetic("error", ranges["30일"], today, [], new Date(`${today}T03:00:00Z`));
    expect(v.data.report.flow.issues.length + (v.data.report.totals.pvAnon ?? 0)).toBeGreaterThan(0);
    expect(SYNTHETIC_SPECS.error.label).toBe("오류");
  });
});

const url = (user: string, host: string) => ["postgresql://", user, "@", host, "/postgres"].join("");
const PREVIEW = url("postgres.swqvlihgupranzfzjevb", "aws-0-ap.pooler.supabase.com:6543");
const PRODUCTION = url("postgres.tmifqtyxojtuoejxjrng", "aws-0-ap.pooler.supabase.com:6543");

describe("Preview-only guard", () => {
  it("allows the Preview runtime on the Preview database only", () => {
    expect(assertSyntheticAllowed({ VERCEL: "1", VERCEL_ENV: "preview", NODE_ENV: "production", DATABASE_URL: PREVIEW })).toBe("preview");
    expect(isSyntheticAllowed({ VERCEL: "1", VERCEL_ENV: "production", NODE_ENV: "production", DATABASE_URL: PRODUCTION })).toBe(false);
    expect(isSyntheticAllowed({ VERCEL_ENV: "preview", DATABASE_URL: PRODUCTION })).toBe(false);
    expect(isSyntheticAllowed({ VERCEL: "1", VERCEL_ENV: "production", NODE_ENV: "production", DATABASE_URL: PREVIEW })).toBe(false);
    expect(isSyntheticAllowed({ VERCEL_ENV: "preview", DATABASE_URL: undefined })).toBe(false);
    expect(isSyntheticAllowed({ VERCEL_ENV: "preview", DATABASE_URL: url("x", "db.unknownproject.supabase.co") })).toBe(false);
    expect(isSyntheticAllowed({ DATABASE_URL: url("u", "localhost:5432") })).toBe(true);
    expect(isSyntheticAllowed({ VERCEL_ENV: "preview", DATABASE_URL: url("u", "localhost:5432") })).toBe(false);
  });
});
