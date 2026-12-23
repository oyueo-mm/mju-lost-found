import { describe, expect, it } from "vitest";

import {
  applyDetailSelection,
  detailLabel,
  detailOptions,
  extractDetailSelection,
  formatDetailLine,
  parseDetailLine,
  toggleDetail,
} from "./detailQuestions";

describe("N-2 detail questionnaire", () => {
  it("shows colors for every category and brand/feature chips only for categories that have them", () => {
    expect(detailOptions(null).brand).toEqual([]);
    expect(detailOptions(null).color).toContain("검정");
    expect(detailOptions("earphones").brand).toContain("애플 에어팟");
    expect(detailOptions("earphones").feature).toContain("케이스 있음");
    expect(detailOptions("etc").feature).toEqual([]);
  });

  it("appends one detail line and keeps the free-text body untouched", () => {
    const next = toggleDetail("학생회관에서 잃어버렸어요.", "color", "흰색", 5000);
    expect(next).toBe("학생회관에서 잃어버렸어요.\n색상: 흰색");
    const more = toggleDetail(next, "feature", "케이스 있음", 5000);
    expect(more).toBe("학생회관에서 잃어버렸어요.\n색상: 흰색 · 특징: 케이스 있음");
    expect(parseDetailLine(more).selection).toEqual({ color: ["흰색"], brand: [], feature: ["케이스 있음"] });
  });

  it("removes the line when the last chip is turned off and works on an empty description", () => {
    const only = toggleDetail("", "color", "검정", 5000);
    expect(only).toBe("색상: 검정");
    expect(toggleDetail(only, "color", "검정", 5000)).toBe("");
    expect(toggleDetail("본문\n색상: 검정", "color", "검정", 5000)).toBe("본문");
  });

  it("keeps a single brand and allows several colors", () => {
    let d = toggleDetail("", "brand", "삼성 버즈", 5000);
    d = toggleDetail(d, "brand", "애플 에어팟", 5000);
    expect(parseDetailLine(d).selection.brand).toEqual(["애플 에어팟"]);
    d = toggleDetail(d, "color", "검정", 5000);
    d = toggleDetail(d, "color", "흰색", 5000);
    expect(d).toBe("색상: 검정, 흰색 · 브랜드: 애플 에어팟");
  });

  it("never treats a sentence in the body as the detail line", () => {
    const body = "색상: 검정이고 학생회관에서 잃어버렸어요\n찾아주세요";
    expect(parseDetailLine(body).selection.color).toEqual([]);
    expect(toggleDetail(body, "color", "흰색", 5000)).toBe(`${body}\n색상: 흰색`);
    // A user-typed value inside the line is kept when another chip changes.
    expect(toggleDetail("본문\n색상: 민트", "color", "흰색", 5000)).toBe("본문\n색상: 민트, 흰색");
  });

  it("does not grow the description past the maximum length", () => {
    const long = "가".repeat(4995);
    expect(toggleDetail(long, "color", "검정", 5000)).toBe(long);
  });

  it("formats and applies a selection, dropping empty groups", () => {
    expect(formatDetailLine({ color: [], brand: ["노스페이스"], feature: [] })).toBe("브랜드: 노스페이스");
    expect(applyDetailSelection("본문\n색상: 검정", { color: [], brand: [], feature: [] })).toBe("본문");
  });

  it("extracts questionnaire values from existing text for the offline benchmark", () => {
    const selection = extractDetailSelection("흰색 에어팟 프로, 케이스에 파란색 스티커", "earphones");
    expect(selection.color).toEqual(["흰색", "파랑"]);
    expect(selection.brand).toEqual(["애플 에어팟"]);
    expect(selection.feature).toContain("스티커 붙음");
  });

  it("labels chips by locale while the stored value stays Korean", () => {
    expect(detailLabel("검정", "ko")).toBe("검정");
    expect(detailLabel("검정", "fr")).toBe("Noir");
    expect(detailLabel("케이스 있음", "ja")).toBe("With case");
    expect(detailLabel("없는값", "en")).toBe("없는값");
  });
});

describe("N-2 category change", () => {
  it("drops brand/feature chips of the previous category but keeps colors and user-typed values", async () => {
    const { pruneDetailsForCategory } = await import("./detailQuestions");
    const before = "본문\n색상: 흰색 · 브랜드: 애플 에어팟 · 특징: 케이스 있음, 반짝이";
    expect(pruneDetailsForCategory(before, "wallet")).toBe("본문\n색상: 흰색 · 특징: 반짝이");
    // 케이스 있음 is also a phone feature, so it stays when moving to phone.
    expect(pruneDetailsForCategory(before, "phone")).toBe("본문\n색상: 흰색 · 특징: 케이스 있음, 반짝이");
    expect(pruneDetailsForCategory("본문", "wallet")).toBe("본문");
  });
});
