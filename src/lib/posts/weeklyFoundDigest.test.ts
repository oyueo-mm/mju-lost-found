import { beforeEach, describe, expect, it, vi } from "vitest";

const { findMany } = vi.hoisted(() => ({ findMany: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { foundPost: { findMany } } }));

const { loadWeeklyFoundDigest, weeklyFoundDigestLink, weeklyFoundDigestOf, weeklyFoundDigestText } = await import("./weeklyFoundDigest");

const row = (campus: string, category: string, categoryCode: string | null = null, subcategory: string | null = null) => ({ campus, category, categoryCode, subcategory });

beforeEach(() => findMany.mockReset());

describe("weeklyFoundDigestOf", () => {
  it("counts by campus (인문 first) and by listed category label, most first", () => {
    const digest = weeklyFoundDigestOf(
      [
        row("자연캠퍼스", "지갑", "wallet"),
        row("인문캠퍼스", "이어폰", "earphones", "earphones.airpods"),
        row("인문캠퍼스", "지갑", "wallet"),
        row("인문캠퍼스", "이어폰", "earphones"),
        row("인문캠퍼스", "홍길동 학생증", null),
      ],
      "2026-12-10",
      "2026-12-16",
    );
    expect(digest).toEqual({
      from: "2026-12-10",
      to: "2026-12-16",
      total: 5,
      campuses: [
        { campus: "인문캠퍼스", total: 4, categories: [{ label: "이어폰", n: 2 }, { label: "기타", n: 1 }, { label: "지갑", n: 1 }] },
        { campus: "자연캠퍼스", total: 1, categories: [{ label: "지갑", n: 1 }] },
      ],
    });
  });
});

describe("weeklyFoundDigestText", () => {
  it("is a short Korean post with counts and the board link only", () => {
    const text = weeklyFoundDigestText(
      weeklyFoundDigestOf([row("인문캠퍼스", "지갑", "wallet"), row("자연캠퍼스", "홍길동 학생증")], "2026-12-10", "2026-12-16"),
      "https://example.test/found",
    );
    expect(text).toBe(
      [
        "[명지대학교 분실물 센터] 이번 주 새로 올라와 보관 중인 습득물 2건 (12/10~12/16)",
        "인문캠퍼스 1건: 지갑 1",
        "자연캠퍼스 1건: 기타 1",
        "잃어버린 물건이 있다면 습득물 게시판에서 확인해 보세요.",
        "https://example.test/found",
      ].join("\n"),
    );
    expect(text).not.toContain("홍길동");
  });

  it("says so when there was nothing new", () => {
    expect(weeklyFoundDigestText(weeklyFoundDigestOf([], "2026-12-10", "2026-12-16"), "L").split("\n")).toEqual([
      "[명지대학교 분실물 센터] 이번 주 새로 올라와 보관 중인 습득물 0건 (12/10~12/16)",
      "이번 주에는 새로 올라와 보관 중인 습득물이 없어요. 지난 습득물도 게시판에서 찾아볼 수 있어요.",
      "L",
    ]);
  });

  it("links the found board on Production with fixed UTM values", () => {
    expect(weeklyFoundDigestLink()).toBe("https://mju-find.vercel.app/found?utm_source=everytime&utm_medium=weekly&utm_campaign=weekly_found");
  });
});

describe("loadWeeklyFoundDigest", () => {
  it("reads public, still-kept found posts from the start of the KST day six days ago, structured fields only", async () => {
    findMany.mockResolvedValueOnce([row("인문캠퍼스", "지갑", "wallet")]);
    const digest = await loadWeeklyFoundDigest(new Date("2026-12-16T14:30:00Z")); // 12-16 23:30 KST
    const args = findMany.mock.calls[0][0];
    expect(args.where).toEqual({ tempHiddenAt: null, removedAt: null, status: "KEEPING", createdAt: { gte: new Date("2026-12-09T15:00:00Z") } });
    expect(Object.keys(args.select).sort()).toEqual(["campus", "category", "categoryCode", "subcategory"]);
    expect(digest).toMatchObject({ from: "2026-12-10", to: "2026-12-16", total: 1 });
  });
});
