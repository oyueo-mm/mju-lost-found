import { beforeEach, describe, expect, it, vi } from "vitest";

const lostPost = { findFirst: vi.fn() };
const foundPost = { findFirst: vi.fn() };
vi.mock("@/lib/db/prisma", () => ({ prisma: { lostPost, foundPost } }));

const { loadNextPostDefaults, carriedCustody } = await import("./nextPostDefaults");

const orgs = [{ organizationId: 10 }];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("loadNextPostDefaults", () => {
  it("carries over only the campus and 게시 주체 of the poster's own previous post", async () => {
    foundPost.findFirst.mockResolvedValueOnce({ campus: "자연캠퍼스", organizationId: 10, custody: null });

    expect(await loadNextPostDefaults("found", "5", 7, orgs)).toEqual({ campus: "자연캠퍼스", organizationId: 10, afterId: 5 });
    expect(foundPost.findFirst).toHaveBeenCalledWith({
      where: { id: 5, userId: 7 },
      select: { campus: true, organizationId: true, custody: true },
    });
    expect(lostPost.findFirst).not.toHaveBeenCalled();
  });

  it("reads no custody for a lost post", async () => {
    lostPost.findFirst.mockResolvedValueOnce({ campus: "인문캠퍼스", organizationId: 10 });

    expect(await loadNextPostDefaults("lost", "5", 7, orgs)).toEqual({ campus: "인문캠퍼스", organizationId: 10, afterId: 5 });
    expect(lostPost.findFirst).toHaveBeenCalledWith({ where: { id: 5, userId: 7 }, select: { campus: true, organizationId: true } });
  });

  it("drops an organization the poster can no longer post as", async () => {
    lostPost.findFirst.mockResolvedValueOnce({ campus: "인문캠퍼스", organizationId: 99 });

    expect(await loadNextPostDefaults("lost", "5", 7, orgs)).toEqual({ campus: "인문캠퍼스", organizationId: null, afterId: 5 });
  });

  // 단계 4 O-1: a batch kept in one office starts each item from the same 보관 상태.
  it("keeps the previous found post's 보관 상태 for 직접 보관 and 기관에 맡김 only", async () => {
    foundPost.findFirst.mockResolvedValueOnce({
      campus: "자연캠퍼스",
      organizationId: null,
      custody: { state: "REPORTED", place: "학생지원팀", confirmedAt: "2026-12-15T00:00:00.000Z", confirmedBy: 3, institution: "학생지원팀" },
    });

    expect(await loadNextPostDefaults("found", "5", 7, orgs)).toEqual({
      campus: "자연캠퍼스",
      organizationId: null,
      custody: { state: "REPORTED", place: "학생지원팀" },
      afterId: 5,
    });
  });

  it("never carries 기타 text, an older state or a broken value", () => {
    expect(carriedCustody({ state: "SELF", place: "" })).toEqual({ state: "SELF", place: "" });
    expect(carriedCustody({ state: "REPORTED", place: "" })).toEqual({ state: "REPORTED", place: "" });
    expect(carriedCustody({ state: "OTHER", place: "", note: "주인에게 직접 연락해 전달 예정" })).toBeNull();
    for (const state of ["PLANNED", "UNKNOWN", "UNHELD"]) expect(carriedCustody({ state, place: "경비실" })).toBeNull();
    for (const raw of [null, undefined, "REPORTED", { state: "NOPE" }, { state: "REPORTED", place: 3 }]) expect(carriedCustody(raw)).toBeNull();
  });

  it("returns nothing for someone else's post or a missing one", async () => {
    foundPost.findFirst.mockResolvedValueOnce(null);

    expect(await loadNextPostDefaults("found", "5", 7, orgs)).toBeNull();
  });

  it("ignores a missing or malformed ?after without querying", async () => {
    for (const param of [undefined, "", "abc", "-1", "0", "1.5", "99999999999999999999"]) {
      expect(await loadNextPostDefaults("found", param, 7, orgs)).toBeNull();
    }
    expect(foundPost.findFirst).not.toHaveBeenCalled();
  });
});
