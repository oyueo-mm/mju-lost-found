import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/posts/service", () => ({ searchPosts: vi.fn() }));

import { clearListCache, LIST_CACHE_MAX_ENTRIES, LIST_CACHE_TTL_MS, listCacheKey, searchPostsCached } from "./listCache";

const base = { type: "found" as const, page: 1, limit: 20, status: "보관 중" };
const page = (n: number) => ({ items: [], page: 1, limit: 20, total: n, totalPages: 1 });

beforeEach(() => clearListCache());

describe("listCacheKey", () => {
  it("keys only fixed filters and refuses search text, author search, periods and deep pages", () => {
    expect(listCacheKey(base)).not.toBeNull();
    expect(listCacheKey({ ...base, q: "검정 지갑" })).toBeNull();
    expect(listCacheKey({ ...base, q: "   " })).not.toBeNull();
    expect(listCacheKey({ ...base, authorQuery: "kim" })).toBeNull();
    expect(listCacheKey({ ...base, eventFrom: new Date() })).toBeNull();
    expect(listCacheKey({ ...base, includeUnknownEventTime: true })).toBeNull();
    expect(listCacheKey({ ...base, page: 21 })).toBeNull();
    expect(listCacheKey({ ...base, type: "all" })).toBeNull();
  });

  it("never puts the search text in a key", () => {
    expect(String(listCacheKey({ ...base, category: "지갑" }))).not.toContain("검정");
  });

  it("separates boards, statuses and pages", () => {
    const keys = [base, { ...base, type: "lost" as const }, { ...base, status: "완료" }, { ...base, page: 2 }].map(listCacheKey);
    expect(new Set(keys).size).toBe(4);
  });
});

describe("searchPostsCached", () => {
  it("loads once inside the TTL, again after it", async () => {
    const load = vi.fn().mockResolvedValueOnce(page(1)).mockResolvedValueOnce(page(2));
    expect((await searchPostsCached(base, load, 1000)).total).toBe(1);
    expect((await searchPostsCached(base, load, 1000 + LIST_CACHE_TTL_MS - 1)).total).toBe(1);
    expect(load).toHaveBeenCalledTimes(1);
    expect((await searchPostsCached(base, load, 1000 + LIST_CACHE_TTL_MS)).total).toBe(2);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("shares one in-flight load between simultaneous requests", async () => {
    let resolve!: (v: ReturnType<typeof page>) => void;
    const load = vi.fn(() => new Promise<ReturnType<typeof page>>((r) => (resolve = r)));
    const a = searchPostsCached(base, load, 5);
    const b = searchPostsCached(base, load, 6);
    resolve(page(7));
    expect((await a).total).toBe(7);
    expect((await b).total).toBe(7);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("does not cache search-text requests", async () => {
    const load = vi.fn().mockResolvedValue(page(0));
    await searchPostsCached({ ...base, q: "지갑" }, load, 1);
    await searchPostsCached({ ...base, q: "지갑" }, load, 2);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("does not keep a failed load", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("db down")).mockResolvedValueOnce(page(3));
    await expect(searchPostsCached(base, load, 1)).rejects.toThrow("db down");
    await new Promise((r) => setTimeout(r, 0));
    expect((await searchPostsCached(base, load, 2)).total).toBe(3);
  });

  it("stays within the entry cap", async () => {
    const load = vi.fn().mockResolvedValue(page(0));
    for (let i = 1; i <= LIST_CACHE_MAX_ENTRIES + 5; i++) await searchPostsCached({ ...base, category: `c${i}` }, load, 1);
    await searchPostsCached({ ...base, category: "c1" }, load, 1); // oldest was evicted
    expect(load).toHaveBeenCalledTimes(LIST_CACHE_MAX_ENTRIES + 6);
  });
});
