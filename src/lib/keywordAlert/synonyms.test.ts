import { describe, expect, it } from "vitest";

import { alertKeywordVariants, matchesAlertKeyword } from "./synonyms";

const post = (text: string) => text.toLowerCase();

describe("키워드 알림 동의어 (M-2)", () => {
  it("matches the listed variants of a whole vocabulary word", () => {
    expect(matchesAlertKeyword(post("도서관에서 AirPods 주웠어요"), "에어팟")).toBe(true);
    expect(matchesAlertKeyword(post("에어팟 프로 케이스"), "airpods")).toBe(true);
    expect(matchesAlertKeyword(post("검은색 스마트폰 습득"), "핸드폰")).toBe(true);
    expect(matchesAlertKeyword(post("Laptop 충전기 포함"), "노트북")).toBe(true);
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
    // 마우스 -> mouse, not inside mousepad
    expect(matchesAlertKeyword(post("mousepad 습득"), "마우스")).toBe(false);
    expect(matchesAlertKeyword(post("무선 mouse 습득"), "마우스")).toBe(true);
    expect(matchesAlertKeyword(post("검은 우산(mouse 모양)"), "마우스")).toBe(true);
  });

  it("does not expand colors, whose loanword forms sit inside other words", () => {
    expect(alertKeywordVariants("파랑")).toEqual([]);
    expect(matchesAlertKeyword(post("블루투스 이어폰"), "파랑")).toBe(false);
    expect(matchesAlertKeyword(post("화이트보드 마커"), "흰색")).toBe(false);
    expect(matchesAlertKeyword(post("블랙박스 메모리카드"), "검정")).toBe(false);
    expect(matchesAlertKeyword(post("까만 우산"), "검정")).toBe(false);
    // the color as typed still matches, as before
    expect(matchesAlertKeyword(post("검정 우산"), "검정")).toBe(true);
  });

  it("looks for a Hangul variant only at the start of a word", () => {
    expect(alertKeywordVariants("gram")).toContain("그램");
    expect(matchesAlertKeyword(post("프로그램 설치된 노트북"), "gram")).toBe(false);
    expect(matchesAlertKeyword(post("LG 그램 노트북"), "gram")).toBe(true);
    // a particle right after the word is fine
    expect(matchesAlertKeyword(post("그램을 잃어버렸어요"), "gram")).toBe(true);
    expect(matchesAlertKeyword(post("(에어팟)을 주웠어요"), "airpods")).toBe(true);
  });

  it("does not expand plain details or model suffixes that are ordinary words", () => {
    expect(alertKeywordVariants("프로")).toEqual([]);
    expect(matchesAlertKeyword(post("프로젝트 노트"), "pro")).toBe(false);
    expect(alertKeywordVariants("케이스")).toEqual([]);
    expect(alertKeywordVariants("에어")).toEqual([]);
  });
});
