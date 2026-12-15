import { beforeEach, describe, expect, it, vi } from "vitest";

const lostFind = vi.fn();
const foundFind = vi.fn();
const createMany = vi.fn();
vi.mock("@/lib/db/prisma", () => ({
  prisma: { lostPost: { findMany: lostFind }, foundPost: { findMany: foundFind }, notification: { createMany } },
}));

const { sendStatusChecks, statusCheckWindow, STATUS_CHECK_MAX_PER_RUN } = await import("./statusCheck");
const { parseStatusCheckRelatedType, statusCheckRelatedType, STATUS_CHECK_RELATED_TYPES } = await import("./statusCheckCodes");

const now = new Date("2026-12-16T18:00:00Z");
beforeEach(() => {
  vi.clearAllMocks();
  lostFind.mockResolvedValue([]);
  foundFind.mockResolvedValue([]);
  createMany.mockImplementation(async ({ data }: { data: unknown[] }) => ({ count: data.length }));
});

describe("오래된 글 상태 확인 알림", () => {
  it("looks only at posts 14-17 and 30-33 days old, open, visible, not kept by an institution", async () => {
    await sendStatusChecks(now);
    expect(lostFind).toHaveBeenCalledTimes(2);
    const lost14 = lostFind.mock.calls[0][0];
    // a deactivated (탈퇴) author is filtered out in the query itself
    expect(lost14.where).toEqual({ createdAt: statusCheckWindow(14, now), status: "SEARCHING", removedAt: null, tempHiddenAt: null, user: { deletedAt: null } });
    expect(lost14.where.createdAt.gte.toISOString()).toBe("2026-11-29T18:00:00.000Z");
    expect(lost14.where.createdAt.lte.toISOString()).toBe("2026-12-02T18:00:00.000Z");
    expect(lost14.take).toBe(STATUS_CHECK_MAX_PER_RUN);
    const found30 = foundFind.mock.calls[1][0];
    expect(found30.where).toEqual({
      createdAt: statusCheckWindow(30, now),
      status: "KEEPING",
      removedAt: null,
      tempHiddenAt: null,
      custodyOrganizationId: null,
      pendingTransferOrganizationId: null,
      user: { deletedAt: null },
    });
    expect(createMany).not.toHaveBeenCalled(); // nothing to send
  });

  it("sends one in-app notification per post and mark, skipping ones already sent", async () => {
    lostFind.mockResolvedValueOnce([{ id: 7, userId: 3, title: "검정 지갑" }]);
    foundFind.mockResolvedValueOnce([{ id: 9, userId: 4, title: "가".repeat(60) }]);
    createMany.mockResolvedValueOnce({ count: 0 }); // the lost one was sent before
    const result = await sendStatusChecks(now);
    expect(result).toEqual({ "lost.14": 0, "found.14": 1, "lost.30": 0, "found.30": 0 });
    const [lost, found] = createMany.mock.calls.map((c) => c[0]);
    expect(lost.skipDuplicates).toBe(true);
    expect(lost.data).toEqual([
      expect.objectContaining({ userId: 3, type: "POST_MANAGED", relatedType: "lost_post_check_14", relatedId: 7, title: "잃어버린 물건을 찾으셨나요?" }),
    ]);
    expect(lost.data[0].content).toContain("'검정 지갑' 글을 올린 지 14일");
    expect(found.data[0]).toEqual(expect.objectContaining({ userId: 4, relatedType: "found_post_check_14", relatedId: 9 }));
    expect(found.data[0].content).toContain(`${"가".repeat(40)}…`);
  });

  it("names its notifications so links and the dashboard can find them", () => {
    expect(STATUS_CHECK_RELATED_TYPES).toEqual(["lost_post_check_14", "lost_post_check_30", "found_post_check_14", "found_post_check_30"]);
    expect(parseStatusCheckRelatedType(statusCheckRelatedType("found", 30))).toEqual({ board: "found", days: 30 });
    expect(parseStatusCheckRelatedType("lost_post")).toBeNull();
    expect(parseStatusCheckRelatedType("lost_post_check_7")).toBeNull();
    expect(parseStatusCheckRelatedType(null)).toBeNull();
  });
});
