import { describe, expect, it } from "vitest";

import { displayReturnedCount } from "./publicStats";

describe("public returned count (N-4)", () => {
  it("hides small samples", () => {
    expect(displayReturnedCount(0)).toBeNull();
    expect(displayReturnedCount(9)).toBeNull();
    expect(displayReturnedCount(Number.NaN)).toBeNull();
  });
  it("rounds down so single cases cannot be followed", () => {
    expect(displayReturnedCount(10)).toBe(10);
    expect(displayReturnedCount(37)).toBe(30);
    expect(displayReturnedCount(99)).toBe(90);
    expect(displayReturnedCount(100)).toBe(100);
    expect(displayReturnedCount(149)).toBe(100);
    expect(displayReturnedCount(151)).toBe(150);
  });
});
