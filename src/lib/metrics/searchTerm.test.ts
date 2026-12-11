import { describe, expect, it } from "vitest";

import { SEARCH_TERM_METRIC_PREFIX } from "@/lib/retention/policy";
import { MAX_TERM_CHARS, narrowsResults, searchDemandCounts, searchTermOf, SEARCH_TERM_PREFIX, STORED_PREFIX } from "./searchTerm";

describe("searchTermOf (what is kept of a search's words)", () => {
  it("normalizes width, case, spacing and edge punctuation", () => {
    expect(searchTermOf("  ＡｉｒＰｏｄｓ   프로  ")).toEqual({ term: "airpods 프로" });
    expect(searchTermOf('"검정 지갑!!"')).toEqual({ term: "검정 지갑" });
    expect(searchTermOf("에어팟​ 케이스\n")).toEqual({ term: "에어팟 케이스" });
    expect(searchTermOf("아이폰 15 프로")).toEqual({ term: "아이폰 15 프로" });
    expect(searchTermOf("갤럭시 s24")).toEqual({ term: "갤럭시 s24" });
    // "|" is the batched write's key separator: never inside a stored name
    expect(searchTermOf("우산|x")).toEqual({ term: "우산 x" });
    expect(searchTermOf("|우산|")).toEqual({ term: "우산" });
  });

  it("has nothing to count for empty words", () => {
    for (const q of [undefined, null, "", "   ", "?!", "\u0000"]) expect(searchTermOf(q)).toBeNull();
  });

  it.each([
    ["60231234", "number"],
    ["학번 6023 1234", "number"],
    ["010-1234-5678", "number"],
    ["01012345678 연락주세요", "number"],
    ["카드 1234.5678", "number"],
    ["010,1234,5678", "number"],
    ["010 -1234 -5678", "number"],
    ["(010) 1234 5678", "number"],
    ["학번:60 23 12 34", "number"],
    ["someone@mju.ac.kr", "address"],
    ["https://example.com/x", "address"],
    ["www.example.org", "address"],
    ["instagram.com 계정", "address"],
    ["도서관 3층에서 검정색 지갑을 잃어버렸어요", "long"],
    ["a b c d e", "long"],
    ["가".repeat(MAX_TERM_CHARS + 1), "long"],
  ])("does not keep %j (%s)", (q, reason) => {
    expect(searchTermOf(q)).toEqual({ skip: reason });
  });

  it("keeps a 4-digit number and up to four words", () => {
    expect(searchTermOf("2024 학생증")).toEqual({ term: "2024 학생증" });
    expect(searchTermOf("아이폰 15 프로 256")).toEqual({ term: "아이폰 15 프로 256" }); // a word between the numbers
    expect(searchTermOf("검정 가죽 반지갑 프라다")).toEqual({ term: "검정 가죽 반지갑 프라다" });
    expect(searchTermOf("가".repeat(MAX_TERM_CHARS))).toEqual({ term: "가".repeat(MAX_TERM_CHARS) });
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
  it("counts a kept term, and its unfiltered miss as unmet demand", () => {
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

  it("keeps no words for a skipped search or past the new-term limit, only board totals", () => {
    const skipped = searchDemandCounts({ board: "all", q: "010-1234-5678", total: 0, filtered: false })!;
    expect(skipped).toEqual([["search.demand.v1.all.all", 1], ["search.demand.v1.all.zero", 1], ["search.demand.v1.all.skip", 1]]);
    expect(JSON.stringify(skipped)).not.toContain("1234");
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
