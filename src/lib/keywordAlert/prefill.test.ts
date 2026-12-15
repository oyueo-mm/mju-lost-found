import { describe, expect, it } from "vitest";

import { keywordAlertPrefillOf, keywordAlertPrefillPath } from "./prefill";

describe("키워드 알림 미리 채우기 (0건 화면)", () => {
  it("takes the words, one of the boards and the source marker, nothing else", () => {
    const p = keywordAlertPrefillOf({ from: "zero", keyword: "  검정   지갑 ", type: "found", userId: "7" });
    expect(p).toEqual({ keyword: "검정 지갑", postType: "found", fromZero: true });
    expect(keywordAlertPrefillPath(p)).toBe("/me/keyword-alerts?from=zero&keyword=%EA%B2%80%EC%A0%95+%EC%A7%80%EA%B0%91&type=found");
  });

  it("drops words the form would refuse and an unknown board", () => {
    expect(keywordAlertPrefillOf({ from: "zero", keyword: "a", type: "admin" })).toEqual({ keyword: "", postType: "all", fromZero: true });
    expect(keywordAlertPrefillOf({ from: "zero", keyword: "가".repeat(200) })?.keyword).toBe("");
    // a sentence is not an alert keyword (matched as one phrase): left empty
    expect(keywordAlertPrefillOf({ from: "zero", keyword: "어제 도서관에서 잃어버린 검정 지갑" })?.keyword).toBe("");
    expect(keywordAlertPrefillOf({ from: "zero", keyword: "검정 가죽 지갑" })?.keyword).toBe("검정 가죽 지갑");
    expect(keywordAlertPrefillOf({ keyword: ["지갑", "카드"], type: ["lost"] })).toEqual({ keyword: "지갑", postType: "lost", fromZero: false });
  });

  it("is nothing without words or the source marker, and the sign-in return path stays on the page", () => {
    expect(keywordAlertPrefillOf({})).toBeNull();
    expect(keywordAlertPrefillOf({ type: "lost" })).toBeNull();
    expect(keywordAlertPrefillPath(null)).toBe("/me/keyword-alerts");
    expect(keywordAlertPrefillPath({ keyword: "", postType: "all", fromZero: true })).toBe("/me/keyword-alerts?from=zero");
  });
});
