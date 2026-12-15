import { beforeEach, describe, expect, it, vi } from "vitest";

const addDailyCount = vi.fn();
const currentAudience = vi.fn();
const seen = new Set<string>();
vi.mock("./record", () => ({
  addDailyCount,
  currentAudience,
  firstSeen: (key: string) => (seen.has(key) ? false : (seen.add(key), true)),
}));
let forwarded = "203.0.113.5";
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": forwarded }) }));

const { admitZeroResult, recordZeroResult, ZERO_RESULT_MAX_PER_HOUR } = await import("./zeroResult");
const { recordZeroResultAction } = await import("@/app/zeroResultActions");

beforeEach(() => {
  vi.clearAllMocks();
  seen.clear();
  forwarded = "203.0.113.5";
  currentAudience.mockResolvedValue("anon");
});

describe("0건 화면 다음 행동 기록", () => {
  it("adds one fixed daily name for visitors and members", async () => {
    expect(await recordZeroResult("alert")).toBe(true);
    currentAudience.mockResolvedValue("member");
    expect(await recordZeroResult("lost_post")).toBe(true);
    expect(addDailyCount.mock.calls).toEqual([["conversion.zero_result.v1.alert"], ["conversion.zero_result.v1.lost_post"]]);
  });

  it("leaves out admins, test-mode accounts and unknown events", async () => {
    currentAudience.mockResolvedValue("internal");
    expect(await recordZeroResult("alert")).toBe(false);
    currentAudience.mockResolvedValue("unclassified");
    expect(await recordZeroResult("alert")).toBe(false);
    currentAudience.mockResolvedValue("member");
    expect(await recordZeroResult("search.keyword")).toBe(false);
    expect(addDailyCount).not.toHaveBeenCalled();
  });

  it("counts a quick repeat from the same client once", async () => {
    await recordZeroResult("alert");
    await recordZeroResult("alert");
    forwarded = "198.51.100.7";
    await recordZeroResult("alert");
    expect(addDailyCount).toHaveBeenCalledTimes(2);
  });

  it("the browser may send only the two button presses", async () => {
    await recordZeroResultAction("alert_created");
    await recordZeroResultAction({ event: "alert" });
    expect(addDailyCount).not.toHaveBeenCalled();
    await recordZeroResultAction("lost_post");
    expect(addDailyCount).toHaveBeenCalledWith("conversion.zero_result.v1.lost_post");
  });

  it("counts a client at most ZERO_RESULT_MAX_PER_HOUR times an hour, before reading the session", async () => {
    const t0 = Date.parse("2026-12-16T00:00:00Z");
    for (let i = 0; i < ZERO_RESULT_MAX_PER_HOUR; i++) expect(admitZeroResult("cap-test", t0 + i)).toBe(true);
    expect(admitZeroResult("cap-test", t0 + 1000)).toBe(false);
    expect(admitZeroResult("cap-other", t0 + 1000)).toBe(true);
    expect(admitZeroResult("cap-test", t0 + 60 * 60 * 1000 + 1)).toBe(true);

    forwarded = "192.0.2.99";
    for (let i = 0; i < ZERO_RESULT_MAX_PER_HOUR; i++) await recordZeroResult(i % 2 ? "alert" : "lost_post");
    currentAudience.mockClear();
    expect(await recordZeroResult("alert_created")).toBe(false);
    expect(currentAudience).not.toHaveBeenCalled();
  });

  it("never throws into the page", async () => {
    currentAudience.mockRejectedValue(new Error("db down"));
    await expect(recordZeroResult("alert")).resolves.toBe(false);
  });
});
