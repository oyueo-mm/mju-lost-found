import { describe, expect, it } from "vitest";

import { keywordAlertHref } from "./ZeroResultActions";

describe("0건 화면 알림 링크", () => {
  it("carries the words and the board to the user's own 키워드 알림 page", () => {
    expect(keywordAlertHref(" 검정  지갑 ", "found")).toBe("/me/keyword-alerts?from=zero&keyword=%EA%B2%80%EC%A0%95+%EC%A7%80%EA%B0%91&type=found");
    expect(keywordAlertHref("a", "admin")).toBe("/me/keyword-alerts?from=zero");
    expect(keywordAlertHref(undefined, undefined)).toBe("/me/keyword-alerts?from=zero");
    // too long for the form, or a sentence (AI search): nothing filled in
    expect(keywordAlertHref("가".repeat(300), "lost")).toBe("/me/keyword-alerts?from=zero&type=lost");
    expect(keywordAlertHref("어제 도서관에서 잃어버린 검정 지갑", "found")).toBe("/me/keyword-alerts?from=zero&type=found");
    expect(keywordAlertHref("검정 가죽 지갑", "found")).toContain("keyword=");
  });
});
