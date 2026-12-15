import { describe, expect, it } from "vitest";

import { alertKeywordVariants, matchesAlertKeyword } from "./synonyms";

const post = (text: string) => text.toLowerCase();

describe("키워드 알림 동의어 (M-2)", () => {
  it("matches the listed variants of a whole vocabulary word", () => {
    expect(matchesAlertKeyword(post("도서관에서 AirPods 주웠어요"), "에어팟")).toBe(true);
    expect(matchesAlertKeyword(post("에어팟 프로 케이스"), "airpods")).toBe(true);
    expect(matchesAlertKeyword(post("검은색 스마트폰 습득"), "핸드폰")).toBe(true);
    expect(matchesAlertKeyword(post("까만 우산"), "검정")).toBe(true);
    expect(matchesAlertKeyword(post("폰케이스 분실"), "휴대폰 케이스")).toBe(true);
    expect(matchesAlertKeyword(post("휴대폰 케이스 분실"), "폰케이스")).toBe(true);
  });

  it("still matches the keyword as typed, and nothing more when it is not a whole vocabulary word", () => {
    expect(matchesAlertKeyword(post("검정 지갑"), "검정 지갑")).toBe(true);
    expect(matchesAlertKeyword(post("까만 지갑"), "검정 지갑")).toBe(false);
    expect(matchesAlertKeyword(post("학생증 케이스"), "학생증 케이스")).toBe(true);
    expect(alertKeywordVariants("홍길동")).toEqual([]);
  });

  it("never looks for one-character variants, and Latin variants only as whole words", () => {
    // 휴대폰 has the variant 폰: not looked for (이어폰 is not a phone)
    expect(alertKeywordVariants("휴대폰")).not.toContain("폰");
    expect(matchesAlertKeyword(post("이어폰 한쪽"), "휴대폰")).toBe(false);
    // 파랑 -> blue, not inside bluetooth
    expect(matchesAlertKeyword(post("bluetooth 이어폰"), "파랑")).toBe(false);
    expect(matchesAlertKeyword(post("blue 우산"), "파랑")).toBe(true);
    expect(matchesAlertKeyword(post("파란 우산(blue)"), "파랑")).toBe(true);
  });

  it("does not expand plain details or model suffixes that are ordinary words", () => {
    expect(alertKeywordVariants("프로")).toEqual([]);
    expect(matchesAlertKeyword(post("프로젝트 노트"), "pro")).toBe(false);
    expect(alertKeywordVariants("케이스")).toEqual([]);
    expect(alertKeywordVariants("에어")).toEqual([]);
  });
});
