import { describe, expect, it } from "vitest";
import { capacityOutlook, outlookLine, resourceOutlook } from "./capacityOutlook";

const limits = { db: 500, storage: 1024 };

describe("capacity outlook (C-5)", () => {
  it("turns 30 days of growth into a daily rate and days until the 70% plan line", () => {
    const o = capacityOutlook({ day: "2026-12-16", dbMb: 100, storageMb: 300 }, { day: "2026-11-16", dbMb: 70, storageMb: 300 }, limits);
    expect(o.db).toMatchObject({ ratio: 0.2, spanDays: 30, growthMb: 30, perDayMb: 1, daysToPlan: 250, level: "ok" });
    expect(o.storage).toMatchObject({ growthMb: 0, perDayMb: 0, daysToPlan: null, level: "ok" });
    expect(outlookLine(o.db)).toBe("최근 30일 +30.0MB(하루 1.00MB) · 이 속도면 70%까지 약 250일.");
    expect(outlookLine(o.storage)).toBe("최근 30일 +0.0MB(하루 0.00MB) · 늘지 않고 있어 70% 도달 예상 없음.");
  });

  it("flags 60% as watch, 70% as plan, and a fast climb as soon before it reaches 60%", () => {
    expect(resourceOutlook(310, 500, null, "2026-12-16").level).toBe("watch");
    expect(resourceOutlook(350, 500, { day: "2026-12-01", mb: 340 }, "2026-12-16")).toMatchObject({ level: "plan", daysToPlan: null });
    // 200MB now, +5MB a day → 350MB (70%) in 30 days
    expect(resourceOutlook(200, 500, { day: "2026-12-06", mb: 150 }, "2026-12-16")).toMatchObject({ perDayMb: 5, daysToPlan: 30, level: "soon" });
    expect(outlookLine(resourceOutlook(350, 500, { day: "2026-12-01", mb: 340 }, "2026-12-16"))).toContain("유료 전환 검토 기준(70%)에 닿았습니다.");
  });

  it("does not compute a rate from fewer than seven days or without an earlier snapshot", () => {
    expect(resourceOutlook(100, 500, { day: "2026-12-12", mb: 90 }, "2026-12-16")).toMatchObject({ spanDays: null, perDayMb: null, daysToPlan: null, level: "ok" });
    expect(outlookLine(resourceOutlook(100, 500, null, "2026-12-16"))).toBe("추이: 기록이 7일 이상 쌓이면 계산합니다.");
  });
});
