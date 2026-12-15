import { describe, expect, it } from "vitest";

import { SEARCH_TERM_METRIC_PREFIX } from "@/lib/retention/policy";
import {
  isVocabularyTerm,
  MAX_SEARCH_CHARS,
  narrowsResults,
  normalizeSearchText,
  searchDemandCounts,
  searchTermOf,
  SEARCH_TERM_PREFIX,
  STORED_PREFIX,
} from "./searchTerm";
import { VOCABULARY } from "./searchVocabulary";

const termOf = (q: string) => searchTermOf(q)?.term ?? null;

describe("searchTermOf: only vocabulary words are kept", () => {
  it("keeps item, brand, model, color and detail words in their canonical form", () => {
    expect(searchTermOf("검정 지갑")).toEqual({ text: "검정 지갑", term: "검정 지갑", exact: true });
    expect(searchTermOf("  ＡｉｒＰｏｄｓ   프로  ")).toMatchObject({ term: "에어팟 프로", exact: true });
    expect(searchTermOf('"검은색 지갑!!"')).toMatchObject({ term: "검정 지갑", exact: true });
    expect(searchTermOf("에어팟​ 케이스\n")).toMatchObject({ term: "에어팟 케이스", exact: true });
    expect(searchTermOf("핸드폰")).toMatchObject({ term: "휴대폰", exact: true });
    expect(searchTermOf("폰케이스")).toMatchObject({ term: "휴대폰 케이스", exact: true });
    expect(searchTermOf("핑크 우산")).toMatchObject({ term: "분홍 우산", exact: true });
    expect(searchTermOf("나이키 바람막이")).toMatchObject({ term: "나이키 바람막이", exact: true });
  });

  it("reads words run together and a particle at the end", () => {
    expect(searchTermOf("검정지갑")).toMatchObject({ term: "검정 지갑", exact: true });
    expect(searchTermOf("에어팟프로케이스")).toMatchObject({ term: "에어팟 프로 케이스", exact: true });
    expect(searchTermOf("지갑을")).toMatchObject({ term: "지갑", exact: true });
    expect(searchTermOf("지갑이요")).toMatchObject({ term: "지갑", exact: true });
    expect(searchTermOf("가방이요")).toMatchObject({ term: "가방", exact: true });
    // at most two particles, and the second only after a word of 2+ characters
    expect(searchTermOf("지갑을을을")).toMatchObject({ term: null, exact: false });
  });

  it("does not let a one-character word absorb a name made of particles", () => {
    for (const name of ["공나은", "공가은", "천가을", "공도은"]) {
      const found = searchTermOf(`${name} 학생증`);
      expect(found?.term).toBe("학생증");
      expect(found?.exact).toBe(false);
    }
    expect(searchTermOf("에어팟이랑 충전기")).toMatchObject({ term: "에어팟 충전기", exact: true });
    expect(searchTermOf("키가")).toMatchObject({ term: "키", exact: true });
  });

  it("keeps one model number of at most three digits, only when a brand or model is named", () => {
    expect(searchTermOf("아이폰 15 프로")).toMatchObject({ term: "아이폰 15 프로", exact: true });
    expect(searchTermOf("갤럭시s24 울트라")).toMatchObject({ term: "갤럭시 s24 울트라", exact: true });
    expect(searchTermOf("아이폰15프로")).toMatchObject({ term: "아이폰 15 프로", exact: true });
    expect(searchTermOf("z플립5")).toMatchObject({ term: "z플립 5", exact: true });
    // no brand or model: the number is dropped
    expect(searchTermOf("2024 학생증")).toMatchObject({ term: "학생증", exact: false });
    expect(searchTermOf("지갑 15")).toMatchObject({ term: "지갑", exact: false });
    // a second number is dropped
    expect(searchTermOf("아이폰 60 23")).toMatchObject({ term: "아이폰 60", exact: false });
  });

  it("drops names, student and phone numbers, addresses and sentences, keeping the rest", () => {
    expect(searchTermOf("학생증 홍길동")).toMatchObject({ term: "학생증", exact: false });
    expect(searchTermOf("홍길동 학생증")).toMatchObject({ term: "학생증", exact: false });
    expect(searchTermOf("홍길동학생증")).toMatchObject({ term: null, exact: false }); // a run-together name is not split off
    expect(searchTermOf("학생증 60231234")).toMatchObject({ term: "학생증", exact: false });
    expect(searchTermOf("아이폰 010-1234-5678")).toMatchObject({ term: "아이폰", exact: false });
    expect(searchTermOf("아이폰 15 6023")).toMatchObject({ term: "아이폰", exact: false }); // 6 digits in all: no number kept
    expect(searchTermOf("지갑 someone@mju.ac.kr")).toMatchObject({ term: "지갑", exact: false });
    expect(searchTermOf("도서관 3층에서 검정색 지갑을 잃어버렸어요")).toMatchObject({ term: "검정 지갑", exact: false });
  });

  it.each([
    "홍길동",
    "김민지",
    "60231234",
    "010-1234-5678",
    "010,1234,5678",
    "학번:60 23 12 34",
    "someone@mju.ac.kr",
    "https://example.com/x",
    "instagram.com",
    "abc.dev",
    "어제 잃어버렸어요",
    "٦٠٢٣١٢٣٤", // Arabic-Indic digits
    "໖໐໒໓໑", // Lao digits
    "６０２３１２３４", // full-width digits
  ])("keeps no words of %j (counted with whether it found anything only)", (q) => {
    const found = searchTermOf(q)!;
    expect(found.term).toBeNull();
    expect(found.exact).toBe(false);
  });

  it("never keeps digits of other scripts, even next to a model", () => {
    expect(termOf("아이폰 ١٥")).toBe("아이폰");
    expect(termOf("아이폰 ٦٠٢٣١")).toBe("아이폰");
  });

  it("keeps at most four words", () => {
    expect(searchTermOf("검정 가죽 반지갑 프라다 카드")).toMatchObject({ term: "검정 가죽 반지갑 프라다", exact: false });
    expect(searchTermOf("검정 가죽 반지갑 프라다")).toMatchObject({ term: "검정 가죽 반지갑 프라다", exact: true });
    expect(termOf("검정 검은색 지갑")).toBe("검정 지갑"); // synonyms count once
  });

  it("never lets the batched write's key separator into a term", () => {
    expect(searchTermOf("우산|x")).toMatchObject({ term: "우산", exact: false });
    expect(searchTermOf("|우산|")).toMatchObject({ term: "우산", exact: true });
    expect(normalizeSearchText("우산｜x")).toBe("우산 x");
  });

  it("has nothing to count for empty words", () => {
    for (const q of [undefined, null, "", "   ", "?!", "\u0000"]) expect(searchTermOf(q)).toBeNull();
  });

  it("looks at no more than the boards accept", () => {
    expect(Array.from(normalizeSearchText("가".repeat(500)))).toHaveLength(MAX_SEARCH_CHARS);
    expect(searchTermOf(`${"홍".repeat(300)} 지갑`)).toMatchObject({ term: null });
  });

  it("stores only vocabulary words: every term it can produce passes isVocabularyTerm", () => {
    for (const q of ["검정 지갑", "아이폰 15 프로", "학생증 홍길동", "폰케이스", "갤럭시s24"]) expect(isVocabularyTerm(termOf(q)!)).toBe(true);
    for (const t of ["홍길동", "학생증 홍길동", "아이폰 15 16", "아이폰 1234", "지갑 a b c d"]) expect(isVocabularyTerm(t)).toBe(false);
  });

  it("has a vocabulary of plain words only (no digits, separators or spaces inside a surface form)", () => {
    for (const [surface, { word }] of VOCABULARY) {
      expect(surface).toMatch(/^[\p{L}]+$/u);
      expect(surface).toBe(surface.normalize("NFKC").toLowerCase());
      expect(word).toMatch(/^[\p{L}]+( [\p{L}]+)?$/u);
    }
  });
});

describe("narrowsResults", () => {
  it("treats category, campus and date ranges as narrowing, never the board's status or sort", () => {
    expect(narrowsResults({ type: "lost", status: "찾는 중", sort: "latest", page: 1 })).toBe(false);
    expect(narrowsResults({ categoryCode: "wallet" })).toBe(true);
    expect(narrowsResults({ campus: "자연캠퍼스" })).toBe(true);
    expect(narrowsResults({ eventFrom: new Date() })).toBe(true);
    expect(narrowsResults({ period: "1w" })).toBe(true);
    expect(narrowsResults({ category: "  " })).toBe(false);
  });
});

describe("searchDemandCounts", () => {
  it("counts an exact term, and its unfiltered miss as unmet demand", () => {
    expect(searchDemandCounts({ board: "found", q: "에어팟", total: 0, filtered: false })).toEqual([
      ["search.demand.v1.found.all", 1],
      ["search.demand.v1.found.zero", 1],
      ["search.term.v1.found.n.에어팟", 1],
      ["search.term.v1.found.z.에어팟", 1],
    ]);
    expect(searchDemandCounts({ board: "found", q: "에어팟", total: 0, filtered: true })).toEqual([
      ["search.demand.v1.found.all", 1],
      ["search.term.v1.found.n.에어팟", 1],
    ]);
    expect(searchDemandCounts({ board: "lost", q: "에어팟", total: 3, filtered: false })).toEqual([
      ["search.demand.v1.lost.all", 1],
      ["search.term.v1.lost.n.에어팟", 1],
    ]);
  });

  it("counts a reduced search under its vocabulary words without a miss (the dropped words may be why)", () => {
    const counts = searchDemandCounts({ board: "lost", q: "학생증 홍길동", total: 0, filtered: false })!;
    expect(counts).toEqual([
      ["search.demand.v1.lost.all", 1],
      ["search.demand.v1.lost.zero", 1],
      ["search.demand.v1.lost.partial", 1],
      ["search.term.v1.lost.p.학생증", 1],
    ]);
    expect(JSON.stringify(counts)).not.toContain("홍길동");
  });

  it("keeps no words for a search without vocabulary words, only how many and whether they found anything", () => {
    const other = searchDemandCounts({ board: "all", q: "홍길동 010-1234-5678", total: 0, filtered: false })!;
    expect(other).toEqual([
      ["search.demand.v1.all.all", 1],
      ["search.demand.v1.all.zero", 1],
      ["search.demand.v1.all.other", 1],
      ["search.demand.v1.all.otherzero", 1],
    ]);
    expect(JSON.stringify(other)).not.toMatch(/홍길동|1234/);
    expect(searchDemandCounts({ board: "all", q: "홍길동", total: 2, filtered: false })).toEqual([
      ["search.demand.v1.all.all", 1],
      ["search.demand.v1.all.other", 1],
    ]);
  });

  it("keeps no words past the new-term limit, only board totals", () => {
    expect(searchDemandCounts({ board: "lost", q: "지갑", total: 0, filtered: false }, false)).toEqual([
      ["search.demand.v1.lost.all", 1],
      ["search.demand.v1.lost.zero", 1],
      ["search.demand.v1.lost.overflow", 1],
    ]);
  });

  it("ignores unknown boards and empty words", () => {
    expect(searchDemandCounts({ board: "admin", q: "지갑", total: 0, filtered: false })).toBeNull();
    expect(searchDemandCounts({ board: "lost", q: " ", total: 0, filtered: false })).toBeNull();
  });

  it("names the stored prefix that the daily retention run deletes", () => {
    expect(SEARCH_TERM_METRIC_PREFIX).toBe(STORED_PREFIX + SEARCH_TERM_PREFIX);
  });
});
