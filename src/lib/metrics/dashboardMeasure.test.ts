import { describe, expect, it } from "vitest";

import { deltaOf, deltaText, findSpike, previousPeriod, rateOf, rateText } from "./dashboardMeasure";

describe("rates keep 0건, 미측정 and 표본 부족 apart", () => {
  it("never turns a missing count into 0%", () => {
    expect(rateText(rateOf(null, 30))).toBe("미측정");
    expect(rateText(rateOf(3, null))).toBe("미측정");
  });

  it("has no rate without a base", () => {
    expect(rateOf(0, 0)).toEqual({ kind: "empty" });
    expect(rateText(rateOf(0, 0))).toBe("-");
  });

  it("does not read a handful as a rate (3 of 3 is not 100%)", () => {
    expect(rateOf(3, 3)).toEqual({ kind: "small", n: 3, d: 3 });
    expect(rateText(rateOf(3, 3))).toBe("표본 부족");
  });

  it("gives a rate from the minimum sample on", () => {
    expect(rateOf(5, 20)).toEqual({ kind: "rate", value: 0.25, n: 5, d: 20 });
    expect(rateText(rateOf(1, 30), 1)).toBe("3.3%");
  });
});

describe("period comparison", () => {
  it("is not made when a period is not fully measured", () => {
    expect(deltaText(deltaOf(10, null))).toBe("비교 불가");
    expect(deltaText(deltaOf(10, 5, { comparable: false }))).toBe("비교 불가");
  });

  it("uses counts below the percentage base, and percent above it", () => {
    expect(deltaText(deltaOf(7, 3), "건")).toBe("+4건");
    expect(deltaText(deltaOf(0, 4), "건")).toBe("−4건");
    expect(deltaText(deltaOf(5, 0), "건")).toBe("+5건");
    expect(deltaText(deltaOf(120, 100))).toBe("+20%");
    expect(deltaText(deltaOf(75, 100))).toBe("−25%");
    expect(deltaText(deltaOf(12, 12))).toBe("변화 없음");
  });

  it("compares with the period of the same length right before", () => {
    expect(previousPeriod("2026-11-16", "2026-12-16")).toEqual({ from: "2026-10-17", until: "2026-11-16", days: 30 });
    expect(previousPeriod("2026-12-15", "2026-12-16")).toEqual({ from: "2026-12-14", until: "2026-12-15", days: 1 });
  });
});

describe("findSpike", () => {
  const base = [40, 42, 38, 45, 41, 39, 44];
  it("finds one bucket far above the usual", () => {
    const s = [...base.slice(0, 3), 260, ...base.slice(3)];
    expect(findSpike(s)).toMatchObject({ index: 3, value: 260 });
    expect(findSpike(s)!.ratio).toBeGreaterThan(5);
  });
  it("ignores ordinary swings, small numbers, too few buckets and unmeasured buckets", () => {
    expect(findSpike([40, 42, 38, 90, 41, 39])).toBeNull(); // about 2x
    expect(findSpike([1, 2, 1, 12, 2, 1, 2])).toBeNull(); // big ratio, tiny numbers
    expect(findSpike([40, 300, 41])).toBeNull(); // not enough buckets to know "usual"
    expect(findSpike([null, null, null, 300, 40, 41])).toBeNull(); // unmeasured is not zero
    expect(findSpike([40, 42, null, 38, 45, 41, 300])?.index).toBe(6);
  });
});
