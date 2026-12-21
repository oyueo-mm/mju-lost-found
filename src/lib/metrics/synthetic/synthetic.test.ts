import { describe, expect, it } from "vitest";

import { generateScenario } from "./generate";
import { SYNTHETIC_SCENARIOS, SYNTHETIC_SPECS, scenarioOfDay, scenariosInRange, windowOf } from "./windows";
import { assertSyntheticAllowed, isSyntheticAllowed } from "./guard";

const url = (user: string, host: string) => ["postgresql://", user, "@", host, "/postgres"].join("");
const PREVIEW = url("postgres.swqvlihgupranzfzjevb", "aws-0-ap.pooler.supabase.com:6543");
const PRODUCTION = url("postgres.tmifqtyxojtuoejxjrng", "aws-0-ap.pooler.supabase.com:6543");

const sessionsByDay = (rows: ReturnType<typeof generateScenario>) => {
  const m = new Map<string, number>();
  for (const [d, k, v] of rows) if (/visit\.session\.(anon|member)$/.test(k)) m.set(d, (m.get(d) ?? 0) + v);
  return m;
};

describe("Preview 가상 통계 시나리오", () => {
  it("windows are disjoint, in the past and before any real day", () => {
    const ws = SYNTHETIC_SCENARIOS.map((s) => windowOf(s));
    for (const w of ws) expect(w.to < "2026-01-01").toBe(true);
    for (const a of SYNTHETIC_SCENARIOS) for (const b of SYNTHETIC_SCENARIOS) if (a !== b) expect(scenariosInRange(windowOf(a).from, windowOf(a).to)).not.toContain(b);
    expect(scenarioOfDay("2025-03-10")).toBe("normal");
    expect(scenarioOfDay("2026-12-21")).toBeNull();
  });

  it.each(SYNTHETIC_SCENARIOS)("%s: deterministic, inside its window, one row per (day, metric), values fit an int", (s) => {
    const a = generateScenario(s);
    expect(generateScenario(s)).toEqual(a);
    const w = windowOf(s);
    const keys = new Set<string>();
    for (const [d, m, v] of a) {
      expect(d >= w.from && d <= w.to).toBe(true);
      expect(Number.isInteger(v) && v > 0 && v <= 2_147_483_647).toBe(true);
      const key = `${d}|${m}`;
      expect(keys.has(key)).toBe(false);
      keys.add(key);
    }
    expect(a.length).toBeGreaterThan(0);
  });

  it("low_sample: a few sessions a day", () => {
    const s = [...sessionsByDay(generateScenario("low_sample")).values()];
    expect(Math.max(...s)).toBeLessThan(20);
  });

  it("spike: three days far above the rest", () => {
    const s = [...sessionsByDay(generateScenario("spike")).entries()].sort(([a], [b]) => a.localeCompare(b));
    const base = s.filter((_, i) => i < 21 || i >= 24).map(([, n]) => n);
    const spike = s.slice(21, 24).map(([, n]) => n);
    expect(Math.min(...spike)).toBeGreaterThan(Math.max(...base) * 2);
  });

  it("long_trend: grows over the window and follows the semester rhythm", () => {
    const m = new Map<string, number>();
    for (const [d, n] of sessionsByDay(generateScenario("long_trend"))) m.set(d.slice(0, 7), (m.get(d.slice(0, 7)) ?? 0) + n);
    expect(generateScenario("long_trend").length).toBeGreaterThan(20000);
    expect(m.get("2024-09")!).toBeGreaterThan(m.get("2024-03")!);
    expect(m.get("2024-07")!).toBeLessThan(m.get("2024-09")!);
  });

  it("missing: no funnel / demand families and five empty days", () => {
    const rows = generateScenario("missing");
    expect(rows.some(([, m]) => m.startsWith("post_funnel."))).toBe(false);
    expect(rows.some(([, m]) => /search\.(term|demand)\./.test(m))).toBe(false);
    const w = windowOf("missing");
    const have = new Set(rows.map(([d]) => d));
    expect(w.days.filter((d) => !have.has(d))).toHaveLength(5);
  });

  it("error: devices above sessions, completes above entries, an unknown name, a near-limit value", () => {
    const rows = generateScenario("error");
    const day = windowOf("error").days[3];
    const sum = (re: RegExp) => rows.filter(([d, m]) => d === day && re.test(m)).reduce((a, [, , v]) => a + v, 0);
    expect(sum(/\.device\.[a-z]+\.session$/)).toBeGreaterThan(sum(/visit\.session\.(anon|member)$/));
    expect(rows.some(([, m]) => m === "audience_v3.visit.unknown.metric")).toBe(true);
    expect(Math.max(...rows.map(([, , v]) => v))).toBeGreaterThan(2_000_000_000);
  });
});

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
    expect(Object.keys(SYNTHETIC_SPECS)).toHaveLength(6);
  });
});
