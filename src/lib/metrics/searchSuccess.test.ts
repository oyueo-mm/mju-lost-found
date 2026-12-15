import { describe, expect, it } from "vitest";

import { creditSearch, parseSearchMark, SEARCH_SUCCESS_WINDOW_MS, searchSuccessOf } from "./searchSuccess";

describe("검색 성공 (30분 내 상세)", () => {
  it("credits the first detail view inside the window once", () => {
    const mark = { at: 1_000_000, hit: false };
    const first = creditSearch(mark, mark.at + 60_000);
    expect(first).toEqual({ hit: true, next: { at: mark.at, hit: true } });
    // the same search window is never credited twice
    expect(creditSearch(first.next, mark.at + 120_000)).toEqual({ hit: false, next: null });
  });

  it("does not credit outside the window, without a search, or with a clock that went back", () => {
    const mark = { at: 1_000_000, hit: false };
    expect(creditSearch(mark, mark.at + SEARCH_SUCCESS_WINDOW_MS).hit).toBe(true); // the edge is inside
    expect(creditSearch(mark, mark.at + SEARCH_SUCCESS_WINDOW_MS + 1)).toEqual({ hit: false, next: null });
    expect(creditSearch(null, mark.at)).toEqual({ hit: false, next: null });
    expect(creditSearch(mark, mark.at - 1)).toEqual({ hit: false, next: null });
    expect(SEARCH_SUCCESS_WINDOW_MS).toBe(30 * 60 * 1000);
  });

  it("reads only a well-formed stored mark", () => {
    expect(parseSearchMark({ at: 5, hit: true })).toEqual({ at: 5, hit: true });
    expect(parseSearchMark({ at: 5 })).toEqual({ at: 5, hit: false });
    expect(parseSearchMark({ at: "5", hit: true })).toBeNull();
    expect(parseSearchMark({ at: Number.NaN })).toBeNull();
    expect(parseSearchMark(null)).toBeNull();
    expect(parseSearchMark("x")).toBeNull();
  });

  it("sums stored and plain counter names, ignoring others and negatives", () => {
    expect(
      searchSuccessOf(
        [
          ["audience_v3.visit.search_success.v1.search", 40],
          ["visit.search_success.v1.search", 2],
          ["audience_v3.visit.search_success.v1.detail", 11],
          ["audience_v3.visit.search_success.v1.detail", -3],
          ["audience_v3.visit.search_success.v1.other", 9],
          ["audience_v3.visit.step.search.post", 7],
        ],
        "2026-12-16",
      ),
    ).toEqual({ since: "2026-12-16", searches: 42, detail: 11 });
  });
});
