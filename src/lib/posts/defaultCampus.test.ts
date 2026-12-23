import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({ lostPost: { findFirst: vi.fn() }, foundPost: { findFirst: vi.fn() } }));
vi.mock("@/lib/db/prisma", () => ({ prisma }));

import { loadLastPostCampus } from "./defaultCampus";

const post = (campus: string, day: number) => ({ campus, createdAt: new Date(Date.UTC(2026, 11, day)) });

describe("loadLastPostCampus", () => {
  beforeEach(() => vi.resetAllMocks());

  it("takes the campus of the member's newest post on either board", async () => {
    prisma.lostPost.findFirst.mockResolvedValue(post("인문캠퍼스", 1));
    prisma.foundPost.findFirst.mockResolvedValue(post("자연캠퍼스", 2));
    expect(await loadLastPostCampus(7)).toBe("자연캠퍼스");
    expect(prisma.lostPost.findFirst.mock.calls[0][0].where).toEqual({ userId: 7 });
  });

  it("is null without a post or a signed-in member", async () => {
    expect(await loadLastPostCampus(7)).toBeNull();
    prisma.lostPost.findFirst.mockClear();
    expect(await loadLastPostCampus(null)).toBeNull();
    expect(prisma.lostPost.findFirst).not.toHaveBeenCalled();
  });
});
