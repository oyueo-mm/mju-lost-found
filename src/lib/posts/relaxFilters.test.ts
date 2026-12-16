import { describe, expect, it } from "vitest";

import { relaxOptions } from "./relaxFilters";

describe("0건 조건 완화 링크", () => {
  it("offers nothing without a filter, or without params", () => {
    expect(relaxOptions("/search", undefined)).toEqual([]);
    expect(relaxOptions("/search", { q: "지갑", type: "found", sort: "latest", page: "2" })).toEqual([]);
    expect(relaxOptions("/search", { q: "지갑", campus: "  ", period: "" })).toEqual([]);
  });

  it("drops one filter group per link and keeps words, board and status", () => {
    const options = relaxOptions("/search", { q: "검정 지갑", type: "found", campus: "자연캠퍼스", categoryCode: "wallet", period: "1w", page: "3" });
    expect(options.map((o) => o.kind)).toEqual(["category", "campus", "period"]);
    const byKind = Object.fromEntries(options.map((o) => [o.kind, new URL(o.href, "https://x.test")]));
    expect(byKind.campus.searchParams.get("campus")).toBeNull();
    expect(byKind.campus.searchParams.get("categoryCode")).toBe("wallet");
    expect(byKind.campus.searchParams.get("q")).toBe("검정 지갑");
    expect(byKind.campus.searchParams.get("type")).toBe("found");
    expect(byKind.campus.searchParams.get("page")).toBeNull();
    expect(byKind.category.searchParams.get("categoryCode")).toBeNull();
    expect(byKind.category.searchParams.get("campus")).toBe("자연캠퍼스");
    expect(byKind.period.searchParams.get("period")).toBeNull();
  });

  it("clears custom dates together and the sub-category with its group", () => {
    const [category, period] = relaxOptions("/found", { from: "2026-12-01", to: "2026-12-10", unknownTime: "include", subcategory: "wallet.card", status: "" });
    expect(category.kind).toBe("category");
    expect(category.href).toBe("/found?from=2026-12-01&to=2026-12-10&unknownTime=include&status=");
    expect(period.kind).toBe("period");
    expect(period.href).toBe("/found?subcategory=wallet.card&status=");
  });

  it("uses the bare path when nothing else is left", () => {
    expect(relaxOptions("/lost", { campus: "서울캠퍼스" })[0].href).toBe("/lost");
  });
});
