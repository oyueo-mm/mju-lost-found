import { describe, expect, it } from "vitest";

import { isZeroResultEvent } from "./zeroResultCodes";
import { zeroResultReportOf } from "./zeroResultReport";

describe("0건 화면 다음 행동 집계", () => {
  it("sums the fixed names only", () => {
    const r = zeroResultReportOf(
      [
        { metric: "conversion.zero_result.v1.alert", value: 3 },
        { metric: "conversion.zero_result.v1.alert", value: 2 },
        { metric: "conversion.zero_result.v1.alert_created", value: 1 },
        { metric: "conversion.zero_result.v1.lost_post", value: 4 },
        { metric: "conversion.zero_result.v1.other", value: 9 },
      ],
      "2026-12-16",
    );
    expect(r).toEqual({ since: "2026-12-16", alert: 5, alertCreated: 1, lostPost: 4 });
  });

  it("accepts only the three events", () => {
    expect(isZeroResultEvent("alert")).toBe(true);
    expect(isZeroResultEvent("alert_created")).toBe(true);
    expect(isZeroResultEvent("search.zero")).toBe(false);
    expect(isZeroResultEvent(1)).toBe(false);
  });
});
