import { beforeEach, describe, expect, it, vi } from "vitest";

// A small in-memory stand-in for the three reads loadReturnCohorts makes. The status-history
// read honours the same filter shape Prisma gets (toStatus in, NOT fromStatus in, post ids),
// so a filter that lets a no-change row through fails here.
type Change = { postType: string; postId: number; fromStatus: string; toStatus: string; createdAt: Date };
type Where = { toStatus?: { in: string[] }; NOT?: { fromStatus?: { in: string[] } }; OR?: { postType: string; postId: { in: number[] } }[] };
let lost: { id: number; createdAt: Date; status: string; campus: string }[] = [];
let found: { id: number; createdAt: Date; status: string; campus: string; custodyOrganizationId: number | null }[] = [];
let changes: Change[] = [];
const seenWhere: Where[] = [];

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    lostPost: { findMany: async ({ take }: { take: number }) => lost.slice(0, take) },
    foundPost: { findMany: async ({ take }: { take: number }) => found.slice(0, take) },
    postStatusChange: {
      findMany: async ({ where }: { where: Where }) => {
        seenWhere.push(where);
        return changes.filter(
          (c) =>
            (!where.toStatus || where.toStatus.in.includes(c.toStatus)) &&
            !(where.NOT?.fromStatus && where.NOT.fromStatus.in.includes(c.fromStatus)) &&
            (!where.OR || where.OR.some((o) => o.postType === c.postType && o.postId.in.includes(c.postId))),
        );
      },
    },
  },
}));

const { loadReturnCohorts } = await import("./opsDashboard");
const NOW = Date.parse("2026-12-16T03:00:00Z");

beforeEach(() => {
  lost = [];
  found = [];
  changes = [];
  seenWhere.length = 0;
});

describe("반환 코호트 조회", () => {
  it("a post done before status history keeps 'time unknown' even after a later 완료→완료 row (institution or custody edit)", async () => {
    found = [{ id: 1, createdAt: new Date("2026-10-01T03:00:00Z"), status: "COMPLETED", campus: "인문캠퍼스", custodyOrganizationId: 4 }];
    changes = [{ postType: "found", postId: 1, fromStatus: "완료", toStatus: "완료", createdAt: new Date("2026-12-01T03:00:00Z") }];
    const c = await loadReturnCohorts("2026-10-01", "2026-10-02", NOW);
    expect(c?.total).toMatchObject({ posts: 1, done: 1, timeUnknown: 1, times: 0, within30: { n: 0, d: 0 } });
    expect(seenWhere[0].NOT).toEqual({ fromStatus: { in: ["찾음", "완료"] } });
  });

  it("uses the first real move into done, not a later no-change row", async () => {
    lost = [{ id: 2, createdAt: new Date("2026-11-01T03:00:00Z"), status: "FOUND", campus: "자연캠퍼스" }];
    changes = [
      { postType: "lost", postId: 2, fromStatus: "찾는 중", toStatus: "찾음", createdAt: new Date("2026-11-03T03:00:00Z") },
      { postType: "lost", postId: 2, fromStatus: "찾음", toStatus: "찾음", createdAt: new Date("2026-11-02T03:00:00Z") },
      { postType: "found", postId: 2, fromStatus: "보관 중", toStatus: "완료", createdAt: new Date("2026-11-01T04:00:00Z") }, // another board's post 2
    ];
    const c = await loadReturnCohorts("2026-11-01", "2026-11-02", NOW);
    expect(c?.total).toMatchObject({ done: 1, timeUnknown: 0, times: 1, within7: { n: 1, d: 1 } });
    expect(c?.truncated).toBe(false);
  });
});
