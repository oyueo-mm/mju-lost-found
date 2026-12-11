import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));

import { funnelReportOf } from "@/lib/metrics/postFunnelReport";
import { biggestDropLine } from "./PostFunnelStats";

describe("biggestDropLine", () => {
  it("names the stage pair with the largest drop", () => {
    const columns = funnelReportOf([
      ["post_funnel.v1.lost.guest.enter", 100],
      ["post_funnel.v1.lost.guest.start", 80],
      ["post_funnel.v1.lost.guest.submit", 30],
    ]);
    expect(biggestDropLine(columns[0])).toBe("분실·비로그인 진입: 작성 시작 → 등록 클릭 구간에서 50건 이탈(62.5%)");
  });

  it("is null without any measured drop", () => {
    expect(biggestDropLine(funnelReportOf([])[0])).toBeNull();
  });
});
