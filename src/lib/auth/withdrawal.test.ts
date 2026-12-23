import { describe, expect, it, vi } from "vitest";

const deletePostDerivedDataInTx = vi.fn();
vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/posts/service", () => ({
  deletePostDerivedDataInTx,
  deletePostRowInTx: vi.fn(),
  deletePostStorageObjects: vi.fn(),
}));
vi.mock("@/lib/images/chatStorage", () => ({ deleteChatImageSafely: vi.fn() }));
vi.mock("@/lib/auth/holdState", () => ({ openHoldReasons: vi.fn(), pendingReportsAbout: vi.fn() }));
vi.mock("@/lib/auth/user", () => ({ soleLeaderOrganizationNames: vi.fn() }));
vi.mock("@/lib/auth/withdrawnIdentity", () => ({
  CURRENT_IDENTITY_KEY_VERSION: 1,
  identityHmac: vi.fn(),
  identitySubject: vi.fn(),
}));
vi.mock("@/lib/comment/remove", () => ({ removeCommentInTx: vi.fn() }));
const deleteActivityMarks = vi.fn(async () => 0);
vi.mock("@/lib/metrics/record", () => ({ deleteActivityMarks }));
vi.mock("@/generated/prisma/client", () => ({
  NotificationType: {},
  OrganizationRequestStatus: {},
  ReportTargetType: { USER: "USER", POST: "POST", COMMENT: "COMMENT", MESSAGE: "MESSAGE", THANK_NOTE: "THANK_NOTE" },
  ReportStatus: { PENDING: "PENDING", DISMISSED: "DISMISSED", ACTIONED: "ACTIONED" },
}));

const { clearPostInTx, withdrawAccount } = await import("./withdrawal");
const { prisma } = (await import("@/lib/db/prisma")) as unknown as { prisma: Record<string, unknown> };
const holdState = await import("@/lib/auth/holdState");
const authUser = await import("@/lib/auth/user");

// 개인정보 감사: a withdrawn user's post that is kept as an emptied
// placeholder gets the same derived-data cleanup as a full delete.
describe("clearPostInTx", () => {
  function tx() {
    return {
      postImage: { findMany: vi.fn().mockResolvedValue([{ imageUrl: "https://x/a.jpg" }]), deleteMany: vi.fn() },
      lostPost: { findUnique: vi.fn().mockResolvedValue({ imageUrl: "https://x/cover.jpg" }), update: vi.fn() },
      foundPost: { findUnique: vi.fn().mockResolvedValue({ imageUrl: null }), update: vi.fn() },
      ownershipCheck: { deleteMany: vi.fn() },
      $executeRaw: vi.fn(),
    };
  }

  it("empties the post, drops its embeddings and its derived rows, and returns its Storage files", async () => {
    const t = tx();
    const urls = await clearPostInTx(t as never, "lost", 5, new Date("2026-10-08T00:00:00Z"));

    expect(t.lostPost.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 5 }, data: expect.objectContaining({ description: "", lostAt: null, lostDate: null }) }),
    );
    expect(t.$executeRaw).toHaveBeenCalledTimes(1);
    expect(deletePostDerivedDataInTx).toHaveBeenCalledWith(t, "lost", 5);
    expect(urls.sort()).toEqual(["https://x/a.jpg", "https://x/cover.jpg"]);
  });

  it("uses the found board for a found post", async () => {
    const t = tx();
    await clearPostInTx(t as never, "found", 9, new Date());

    expect(deletePostDerivedDataInTx).toHaveBeenCalledWith(t, "found", 9);
    // N-1: the finder's private ownership memo goes with the content.
    expect(t.ownershipCheck.deleteMany).toHaveBeenCalledWith({ where: { foundPostId: 9 } });
  });
});

// 회원탈퇴 also deletes the member's 이용 일자 기록 (ActivityDay), inside the
// same transaction and for this member only.
describe("withdrawAccount: 이용 일자 기록", () => {
  // Every model answers with "nothing there"; the user row exists.
  function fakeTx(user: Record<string, unknown>) {
    const empty = (model: string, method: string) =>
      method === "findMany" ? [] : method === "findUnique" ? (model === "user" ? user : null) : method === "count" ? 0 : { count: 0 };
    return new Proxy({} as Record<string, unknown>, {
      get: (_t, model: string) =>
        model === "$queryRaw" || model === "$executeRaw"
          ? async () => []
          : new Proxy({}, { get: (_m, method: string) => async () => empty(model, method) }),
    });
  }

  it("deletes this member's marks within the withdrawal transaction", async () => {
    const user = { id: 7, email: "a@mju.ac.kr", googleId: "g", deletedAt: null, withdrawnAt: null };
    const tx = fakeTx(user);
    prisma.$transaction = async (fn: (t: unknown) => unknown) => fn(tx);
    vi.mocked(authUser.soleLeaderOrganizationNames).mockResolvedValue([]);
    vi.mocked(holdState.pendingReportsAbout).mockResolvedValue([] as never);
    vi.mocked(holdState.openHoldReasons).mockResolvedValue([]);

    expect(await withdrawAccount(7)).toEqual({ kind: "ok", held: false });
    expect(deleteActivityMarks).toHaveBeenCalledTimes(1);
    const [db, ids] = deleteActivityMarks.mock.calls[0] as unknown as [unknown, number[]];
    expect(db).toBe(tx); // the transaction client, not the global one
    expect(ids).toEqual([7]);
  });

  it("clears the member's 최근 활동 감지 시각 and login time on the account row", async () => {
    const user = { id: 7, email: "a@mju.ac.kr", googleId: "g", deletedAt: null, withdrawnAt: null, lastActiveAt: new Date(), lastLoginAt: new Date() };
    const base = fakeTx(user);
    const updates: { where: unknown; data: Record<string, unknown> }[] = [];
    const tx = new Proxy(base, {
      get: (target, model: string) =>
        model === "user"
          ? new Proxy(target.user as object, {
              get: (m, method: string) =>
                method === "update" ? async (args: (typeof updates)[number]) => (updates.push(args), user) : (m as Record<string, unknown>)[method],
            })
          : target[model],
    });
    prisma.$transaction = async (fn: (t: unknown) => unknown) => fn(tx);
    vi.mocked(authUser.soleLeaderOrganizationNames).mockResolvedValue([]);
    vi.mocked(holdState.pendingReportsAbout).mockResolvedValue([] as never);
    vi.mocked(holdState.openHoldReasons).mockResolvedValue([]);

    expect(await withdrawAccount(7)).toEqual({ kind: "ok", held: false });
    const account = updates.find((u) => "withdrawnAt" in u.data);
    expect(account?.where).toEqual({ id: 7 });
    expect(account?.data).toMatchObject({ lastActiveAt: null, lastLoginAt: null });
  });

  it("deletes nothing when the withdrawal does not happen", async () => {
    deleteActivityMarks.mockClear();
    prisma.$transaction = async (fn: (t: unknown) => unknown) => fn(fakeTx({ id: 7, withdrawnAt: new Date() }));
    expect(await withdrawAccount(7)).toEqual({ kind: "not_found" });
    vi.mocked(authUser.soleLeaderOrganizationNames).mockResolvedValue(["단체"]);
    prisma.$transaction = async (fn: (t: unknown) => unknown) => fn(fakeTx({ id: 8, email: "b@mju.ac.kr", deletedAt: null, withdrawnAt: null }));
    expect(await withdrawAccount(8)).toEqual({ kind: "sole_leader_block", organizationNames: ["단체"] });
    expect(deleteActivityMarks).not.toHaveBeenCalled();
  });
});

// Phase 3-B: 감사 후기 on withdrawal.
describe("withdrawAccount: 감사 후기", () => {
  function recordingTx(user: Record<string, unknown>, received: number[], reports: unknown[]) {
    const calls: { model: string; method: string; args: unknown }[] = [];
    const answer = (model: string, method: string) => {
      if (model === "thankNote" && method === "findMany") return received.map((id) => ({ id }));
      if (model === "report" && method === "findMany") return reports;
      return method === "findMany" ? [] : method === "findUnique" ? (model === "user" ? user : null) : method === "count" ? 0 : { count: 0 };
    };
    const tx = new Proxy({} as Record<string, unknown>, {
      get: (_t, model: string) =>
        model === "$queryRaw" || model === "$executeRaw"
          ? async () => []
          : new Proxy({}, { get: (_m, method: string) => async (args: unknown) => (calls.push({ model, method, args }), answer(model, method)) }),
    });
    return { tx, calls };
  }

  it("deletes the reviews the member received, keeps one still needed as report evidence (hidden, unpublished), and unpublishes the ones they sent", async () => {
    const user = { id: 7, email: "a@mju.ac.kr", googleId: "g", deletedAt: null, withdrawnAt: null };
    const { tx, calls } = recordingTx(user, [11, 12], [{ targetType: "THANK_NOTE", targetId: 12, status: "PENDING", processedAt: null, createdAt: new Date() }]);
    prisma.$transaction = async (fn: (t: unknown) => unknown) => fn(tx);
    vi.mocked(authUser.soleLeaderOrganizationNames).mockResolvedValue([]);
    vi.mocked(holdState.pendingReportsAbout).mockResolvedValue([] as never);
    vi.mocked(holdState.openHoldReasons).mockResolvedValue([]);

    expect(await withdrawAccount(7)).toEqual({ kind: "ok", held: false });
    const notes = calls.filter((c) => c.model === "thankNote");
    expect(notes.find((c) => c.method === "findMany")?.args).toEqual({ where: { receiverUserId: 7 }, select: { id: true } });
    // the report lookup covers the received reviews
    const reportQuery = calls.find((c) => c.model === "report" && c.method === "findMany")?.args as { where: { OR: unknown[] } };
    expect(reportQuery.where.OR).toContainEqual({ targetType: "THANK_NOTE", targetId: { in: [11, 12] } });
    expect(notes.find((c) => c.method === "deleteMany")?.args).toEqual({ where: { id: { in: [11] } } });
    expect(notes.filter((c) => c.method === "updateMany").map((c) => c.args)).toEqual([
      { where: { id: { in: [12] } }, data: { publishedAt: null, hiddenAt: expect.any(Date) } },
      { where: { senderUserId: 7, publishedAt: { not: null } }, data: { publishedAt: null } },
      { where: { senderUserId: 7, senderPublicAt: { not: null } }, data: { senderPublicAt: null } },
    ]);
    // N-7: their consented satisfaction answers and the consent end with the account, on both sides
    expect(calls.filter((c) => c.model === "postReturn" && c.method === "updateMany").map((c) => c.args)).toEqual([
      { where: { ownerUserId: 7, ownerRating: { not: null } }, data: { ownerRating: null, ownerRatingConsentAt: null } },
      { where: { finderUserId: 7, finderRating: { not: null } }, data: { finderRating: null, finderRatingConsentAt: null } },
    ]);
  });

  it("with nothing received, deletes no review and only unpublishes sent ones", async () => {
    const user = { id: 7, email: "a@mju.ac.kr", googleId: "g", deletedAt: null, withdrawnAt: null };
    const { tx, calls } = recordingTx(user, [], []);
    prisma.$transaction = async (fn: (t: unknown) => unknown) => fn(tx);
    vi.mocked(authUser.soleLeaderOrganizationNames).mockResolvedValue([]);
    vi.mocked(holdState.pendingReportsAbout).mockResolvedValue([] as never);
    vi.mocked(holdState.openHoldReasons).mockResolvedValue([]);

    expect(await withdrawAccount(7)).toEqual({ kind: "ok", held: false });
    const notes = calls.filter((c) => c.model === "thankNote");
    expect(notes.some((c) => c.method === "deleteMany")).toBe(false);
    expect(notes.filter((c) => c.method === "updateMany")).toHaveLength(2);
  });
});
