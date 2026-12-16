import { describe, expect, it } from "vitest";
import { PERF_BUDGET, PERF_THROTTLE, inpOf, judgePerf } from "./mobilePerf.mjs";

describe("mobile performance budget (X-3)", () => {
  it("uses the web.dev 'good' thresholds and Lighthouse-like mobile throttling", () => {
    expect(PERF_BUDGET).toEqual({ lcpMs: 2500, inpMs: 200 });
    expect(PERF_THROTTLE.cpuRate).toBe(4);
    expect(PERF_THROTTLE.latencyMs).toBe(150);
    expect(PERF_THROTTLE.downloadBytesPerSec).toBe(209715);
  });

  it("takes the slowest interaction as INP and null when none was recorded", () => {
    expect(inpOf({ 1: 24, 2: 88, 3: 40 })).toBe(88);
    expect(inpOf({})).toBeNull();
    expect(inpOf(undefined)).toBeNull();
  });

  it("counts each over-budget screen once and lists what was not measured", () => {
    const verdict = judgePerf([
      { name: "home", lcp: 2600, inp: 260 },
      { name: "lost", lcp: 900, inp: 40 },
      { name: "post", lcp: null, inp: 16 },
      { name: "found", lcp: 2500, inp: 200 },
    ]);
    expect(verdict.over).toEqual(["home LCP 2600ms", "home INP 260ms"]);
    expect(verdict.overPages).toBe(1);
    expect(verdict.unmeasured).toEqual(["post:LCP"]);
    expect(verdict.summary).toContain("초과 화면 1/4");
    expect(verdict.summary).toContain("post LCP -ms / INP 16ms");
  });
});
