import { describe, expect, it } from "vitest";

import { VOCABULARY } from "@/lib/metrics/searchVocabulary";

import { applySuggestion, MAX_SUGGESTIONS, suggestWords } from "./suggestWords";

describe("검색어 자동 완성", () => {
  it("completes the word being typed with representative item words", () => {
    const { from, words } = suggestWords("지");
    expect(from).toBe(0);
    expect(words).toContain("지갑");
    expect(words.length).toBeLessThanOrEqual(MAX_SUGGESTIONS);
  });

  it("only completes the last word and keeps what came before", () => {
    const { from, words } = suggestWords("검정 지");
    expect(from).toBe(3);
    expect(words).toContain("지갑");
    expect(applySuggestion("검정 지", from, "지갑")).toBe("검정 지갑 ");
  });

  it("matches synonyms but offers the representative word", () => {
    expect(suggestWords("핸드").words).toContain("휴대폰");
    expect(suggestWords("iph").words).toEqual([]); // models are not offered
    expect(suggestWords("nik").words).toContain("나이키");
  });

  it("offers nothing for empty, finished or unknown words", () => {
    expect(suggestWords("").words).toEqual([]);
    expect(suggestWords("검정 ").words).toEqual([]);
    expect(suggestWords("지갑").words).toEqual([]);
    expect(suggestWords("홍길").words).toEqual([]);
  });

  it("never offers anything outside the allowed vocabulary", () => {
    const allowed = new Set([...VOCABULARY.values()].map((v) => v.word));
    for (const text of ["가", "나", "다", "마", "아", "휴", "에", "s", "a", "b", "카", "책"]) {
      for (const word of suggestWords(text, 50).words) expect(allowed.has(word), `${text} -> ${word}`).toBe(true);
    }
  });

  it("only offers item and brand words", () => {
    for (const text of ["프", "맥", "천", "검", "빨", "가"]) {
      for (const word of suggestWords(text, 50).words) {
        const kinds = [...VOCABULARY.values()].filter((v) => v.word === word).map((v) => v.kind);
        expect(kinds.some((k) => k === "item" || k === "brand"), `${text} -> ${word}`).toBe(true);
      }
    }
  });
});
