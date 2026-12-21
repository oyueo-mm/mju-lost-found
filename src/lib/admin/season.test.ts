import { describe, expect, it } from "vitest";

import { ITEM_PERMISSION_KEYS } from "@/lib/permissions/definitions";
import { operatingSeason, visibleChecklist } from "./season";

// KST midnight of a day, as UTC
const kst = (iso: string) => new Date(`${iso}T00:00:00+09:00`);

describe("N-5 operatingSeason", () => {
  it("finds the season by the KST day, window ends included", () => {
    expect(operatingSeason(kst("2027-03-02"))?.key).toBe("spring-start");
    expect(operatingSeason(kst("2026-12-17"))?.key).toBe("fall-final");
    expect(operatingSeason(kst("2026-12-24"))?.kind).toBe("final");
    expect(operatingSeason(kst("2026-10-10"))?.kind).toBe("midterm");
    // 2026-11-30 15:00 UTC is already 12-01 in KST
    expect(operatingSeason(new Date("2026-11-30T15:00:00Z"))?.key).toBe("fall-final");
  });

  it("shows nothing between seasons", () => {
    for (const day of ["2027-03-20", "2027-05-15", "2026-11-15", "2026-09-20"]) expect(operatingSeason(kst(day))).toBeNull();
  });

  it("방학(해를 넘기는 겨울방학 포함)에는 신학기 준비 점검표를 보인다", () => {
    for (const day of ["2026-12-25", "2027-01-20", "2027-02-14"]) expect(operatingSeason(kst(day))?.key).toBe("winter-break");
    expect(operatingSeason(kst("2027-07-20"))?.kind).toBe("break");
  });

  it("never sets a disposal rule: the end-of-term step points to the long-term list and the agency's own guidance", () => {
    const final = operatingSeason(kst("2026-12-10"))!;
    expect(final.checklist[0]).toMatchObject({ href: "/items?view=longterm" });
    expect(final.checklist[0].text).toContain("담당 기관 지침");
    expect(final.checklist.map((c) => c.text).join(" ")).not.toMatch(/폐기|일괄 삭제/);
  });

  it("lists only the steps the account can open", () => {
    const season = operatingSeason(kst("2027-03-02"))!;
    const itemsOnly = visibleChecklist(season, (keys) => keys.some((k) => (ITEM_PERMISSION_KEYS as readonly string[]).includes(k)));
    expect(itemsOnly.map((c) => c.href)).toEqual(["/items"]);
    expect(visibleChecklist(season, () => true)).toHaveLength(5);
    expect(visibleChecklist(season, () => false)).toEqual([]);
  });
});
