import { describe, expect, it } from "vitest";

import {
  LONG_TERM_CUSTODY_DEFAULT_DAYS,
  custodyDaysElapsed,
  custodyStartedAt,
  longTermCutoff,
  parseLongTermDays,
} from "./longTermCustody";

describe("parseLongTermDays", () => {
  it("accepts only the fixed options and falls back to the default", () => {
    expect(LONG_TERM_CUSTODY_DEFAULT_DAYS).toBe(14);
    expect(parseLongTermDays("7")).toBe(7);
    expect(parseLongTermDays("60")).toBe(60);
    expect(parseLongTermDays(undefined)).toBe(14);
    expect(parseLongTermDays("15")).toBe(14);
    expect(parseLongTermDays("0")).toBe(14);
    expect(parseLongTermDays("-7")).toBe(14);
    expect(parseLongTermDays("7; DROP")).toBe(14);
  });
});

describe("custodyStartedAt", () => {
  const created = new Date("2026-11-01T03:00:00Z");
  it("uses the institution's confirmation time when it is a valid ISO time", () => {
    expect(custodyStartedAt("2026-11-05T01:00:00.000Z", created).toISOString()).toBe("2026-11-05T01:00:00.000Z");
  });
  it("falls back to the post's creation time for missing or malformed confirmations", () => {
    expect(custodyStartedAt(null, created)).toBe(created);
    expect(custodyStartedAt(undefined, created)).toBe(created);
    expect(custodyStartedAt("어제", created)).toBe(created);
    expect(custodyStartedAt("2026-13-45T99:00:00Z", created)).toBe(created);
  });
});

describe("custodyDaysElapsed", () => {
  it("counts KST calendar days, not 24-hour spans", () => {
    // 2026-12-01 23:30 KST -> 2026-12-02 00:10 KST is one KST day later.
    expect(custodyDaysElapsed(new Date("2026-12-01T14:30:00Z"), new Date("2026-12-01T15:10:00Z"))).toBe(1);
    // Same KST day.
    expect(custodyDaysElapsed(new Date("2026-12-01T15:10:00Z"), new Date("2026-12-02T14:50:00Z"))).toBe(0);
  });
  it("never goes below zero for a start in the future", () => {
    expect(custodyDaysElapsed(new Date("2026-12-03T00:00:00Z"), new Date("2026-12-01T00:00:00Z"))).toBe(0);
  });
});

describe("longTermCutoff", () => {
  const now = new Date("2026-12-16T05:00:00Z"); // 2026-12-16 14:00 KST
  it("puts the boundary on a KST midnight", () => {
    // 14 days: started on or before 2026-12-02 (KST) -> before 2026-12-03 00:00 KST.
    expect(longTermCutoff(14, now).toISOString()).toBe("2026-12-02T15:00:00.000Z");
  });
  it.each([7, 14, 30, 60])("agrees with custodyDaysElapsed for %i days", (days) => {
    const cutoff = longTermCutoff(days, now);
    const justBefore = new Date(cutoff.getTime() - 1);
    expect(custodyDaysElapsed(justBefore, now)).toBe(days);
    expect(custodyDaysElapsed(cutoff, now)).toBe(days - 1);
  });
});
