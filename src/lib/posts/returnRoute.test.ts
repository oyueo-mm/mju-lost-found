import { beforeEach, describe, expect, it, vi } from "vitest";

const NOW = Date.parse("2026-12-16T03:00:00Z");
type Change = { id: number; toStatus: string; changedByUserId: number | null; createdAt: Date; action: string | null; reason: string | null };
let user: { id: number; isAdmin: boolean } | null;
let post: { userId: number; status: string } | null;
let change: Change | null;
let audience: "member" | "internal" | "unclassified";
const counts: string[] = [];

vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => user }));
vi.mock("@/lib/metrics/audience", () => ({ classifyActor: async () => ({ audience, role: "member", organizationId: null }) }));
vi.mock("@/lib/metrics/record", () => ({ addDailyCount: (metric: string) => counts.push(metric) }));
vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    lostPost: { findUnique: async () => post },
    foundPost: { findUnique: async () => post },
    postStatusChange: { findFirst: async () => change },
  },
}));

const { recordReturnRoute } = await import("./returnRoute");
let nextId = 1;

beforeEach(() => {
  counts.length = 0;
  user = { id: 7, isAdmin: false };
  post = { userId: 7, status: "FOUND" };
  audience = "member";
  change = { id: nextId++, toStatus: "찾음", changedByUserId: 7, createdAt: new Date(NOW - 60_000), action: "owner_status", reason: null };
});

describe("반환 경로 (R-2)", () => {
  it("counts the author's answer once per completion, by board, route and member/staff only", async () => {
    expect(await recordReturnRoute({ type: "lost", id: 3, route: "desk" }, NOW)).toBe("recorded");
    expect(await recordReturnRoute({ type: "lost", id: 3, route: "chat" }, NOW + 1000)).toBe("ignored"); // same completion
    expect(counts).toEqual(["return.route.v1.lost.desk.member"]);

    post = { userId: 7, status: "COMPLETED" };
    change = { ...change!, id: nextId++, toStatus: "완료" };
    audience = "internal";
    expect(await recordReturnRoute({ type: "found", id: 4, route: "other" }, NOW)).toBe("recorded");
    expect(counts.at(-1)).toBe("return.route.v1.found.other.internal");
  });

  it("rejects anything but a fixed route, a board and a positive id", async () => {
    for (const input of [null, "x", { type: "lost", id: 3, route: "phone" }, { type: "lost", id: 3, route: "desk|x" }, { type: "all", id: 3, route: "desk" }, { type: "lost", id: -1, route: "desk" }, { type: "lost", id: 1.5, route: "desk" }, { type: "lost", id: "3", route: "desk" }]) {
      expect(await recordReturnRoute(input, NOW)).toBe("ignored");
    }
    expect(counts).toEqual([]);
  });

  it("only the signed-in author, right after their own post-page completion", async () => {
    const cases: [string, () => void][] = [
      ["signed out", () => (user = null)],
      ["not the author", () => (post = { userId: 8, status: "FOUND" })],
      ["post still open", () => (post = { userId: 7, status: "SEARCHING" })],
      ["no history", () => (change = null)],
      ["last change reverted", () => (change = { ...change!, toStatus: "찾는 중" })],
      ["someone else's change", () => (change = { ...change!, changedByUserId: 9 })],
      ["chat-room completion", () => (change = { ...change!, reason: "chat" })],
      ["institution action", () => (change = { ...change!, action: "return" })],
      ["too late", () => (change = { ...change!, createdAt: new Date(NOW - 31 * 60_000) })],
      ["clock ahead", () => (change = { ...change!, createdAt: new Date(NOW + 60_000) })],
      ["test-mode account", () => (audience = "unclassified")],
    ];
    for (const [name, arrange] of cases) {
      user = { id: 7, isAdmin: false };
      post = { userId: 7, status: "FOUND" };
      audience = "member";
      change = { id: nextId++, toStatus: "찾음", changedByUserId: 7, createdAt: new Date(NOW - 60_000), action: "owner_status", reason: null };
      arrange();
      expect(await recordReturnRoute({ type: "lost", id: 3, route: "desk" }, NOW), name).toBe("ignored");
    }
    expect(counts).toEqual([]);
  });
});
