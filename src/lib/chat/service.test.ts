import { beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@/generated/prisma/client";
// Release C (M-1): services take the acting user (id + suspension state).
const actor = (id: number) => ({ id, isSuspended: false, suspendedUntil: null });


class FakePrismaClientKnownRequestError extends Error {
  code: string;
  constructor(code: string) {
    super("mock prisma error");
    this.code = code;
  }
}

const chatRoom = { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn() };
const message = {
  findMany: vi.fn(),
  updateMany: vi.fn(),
  update: vi.fn(),
  findUnique: vi.fn(),
  findFirst: vi.fn(),
  count: vi.fn(),
};
// count: 회원탈퇴 send block (sendMessage) -- 0 = nobody in the room withdrew.
const userTable = { findUnique: vi.fn(), count: vi.fn(async () => 0) };
const notification = { updateMany: vi.fn() };
const lostPostTable = { findUnique: vi.fn() };
const foundPostTable = { findUnique: vi.fn() };
// Phase 12-9: getOrCreateDirectChatRoom's own commentId resolution.
const commentTable = { findUnique: vi.fn() };
// Phase D-4
const messageReaction = { deleteMany: vi.fn(), create: vi.fn(), findMany: vi.fn() };
// Phase N
const chatRead = { findUnique: vi.fn(), findMany:vi.fn().mockResolvedValue([]), upsert: vi.fn() };
// Phase 12-11: organization-inquiry chat -- who currently manages which
// org (participantIdsOf/listChatRoomsForUser/countUnreadMessagesForUser),
// and the org row itself (resolveDetailDTO's org branch,
// getOrCreateOrganizationChatRoom's ACTIVE/INACTIVE check).
const organizationMember = { findMany: vi.fn() };
const organizationTable = { findUnique: vi.fn() };
const $queryRaw = vi.fn();
const txChatRoomCreate = vi.fn();
const txMessageCreate = vi.fn();
const txNotificationCreate = vi.fn();
const txNotificationCreateMany = vi.fn();
const txOrganizationMemberFindMany = vi.fn();
// notification/recipients.ts::notifyUser's active-recipient check: 1 =
// the recipient is an active (not deactivated) user.
const txUserCount = vi.fn(async () => 1);
const $transaction = vi.fn(async (fn: (tx: unknown) => unknown) =>
  fn({
    chatRoom: { create: txChatRoomCreate },
    message: { create: txMessageCreate },
    notification: { create: txNotificationCreate, createMany: txNotificationCreateMany },
    organizationMember: { findMany: txOrganizationMemberFindMany },
    user: { count: txUserCount },
  }),
);

// Phase J-2: no `match` key at all on the mocked prisma object -- if any
// chat code path still touched prisma.match, it would throw "Cannot read
// properties of undefined", proving the Match domain is genuinely gone
// from this service.
// Admin chat access Phase: report lookups + the access audit log.
const reportTable = { findUnique: vi.fn() };
const adminAccessLog = { create: vi.fn() };
vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    report: reportTable,
    adminAccessLog,
    chatRoom,
    message,
    messageReaction,
    chatRead,
    user: userTable,
    notification,
    lostPost: lostPostTable,
    foundPost: foundPostTable,
    comment: commentTable,
    organizationMember,
    organization: organizationTable,
    $transaction,
    $queryRaw,
  },
}));
vi.mock("@/generated/prisma/client", () => ({
  NotificationType: { MESSAGE: "MESSAGE", ORGANIZATION_CHAT_RECEIVED: "ORGANIZATION_CHAT_RECEIVED" },
  OrganizationRole: { LEADER: "LEADER", ADMIN: "ADMIN", MEMBER: "MEMBER" },
  OrganizationStatus: { ACTIVE: "ACTIVE", INACTIVE: "INACTIVE" },
  Prisma: { PrismaClientKnownRequestError: FakePrismaClientKnownRequestError },
}));
// Phase 12-11: getOrCreateOrganizationChatRoom's own manager-self-check --
// mocked wholesale (same convention every other collaborator in this file
// follows), same module organization/authz.ts's own tests already cover
// in isolation.
const getMembership = vi.fn();
vi.mock("@/lib/organization/authz", () => ({ getMembership }));
// Phase 12-11: the org-manager notification fan-out -- mocked wholesale so
// these tests assert *that* it was called with the right input, not its
// own internals (already covered by notification/adminFanout.test.ts).
const fanOutToOrganizationManagers = vi.fn();
vi.mock("@/lib/notification/adminFanout", () => ({ fanOutToOrganizationManagers }));
vi.mock("@/lib/auth/suspension", () => ({
  isCurrentlySuspended: (user: { isSuspended?: boolean }) => Boolean(user?.isSuspended),
}));
// Phase 28-3: sendMessage()'s own image-path re-validation -- mocked
// wholesale (same convention every other collaborator in this file
// follows) so these tests control exactly what a "valid" vs "wrong room"
// path looks like without depending on the real regex.
const parseChatImagePathname = vi.fn();
// Chat image Phase: private chat-images bucket helpers.
const chatImageExists = vi.fn();
// Phase 10B: deleteMessage()'s own self-delete image cleanup.
const deleteChatImageSafely = vi.fn();
vi.mock("@/lib/images/pathname", () => ({ parseChatImagePathname }));
vi.mock("@/lib/images/chatStorage", () => ({ chatImageExists, deleteChatImageSafely }));
// Legal pre-beta Phase: the real image check (lib/images/sanitize.ts) is
// tested on its own; here every uploaded object is a valid image.
const sanitizeStoredImage = vi.fn();
vi.mock("@/lib/images/sanitize", () => ({ sanitizeStoredImage }));
// Phase N: every write path (sendMessage/toggleMessageReaction/
// markChatRoomRead) fires a best-effort realtime broadcast -- mocked
// wholesale here (same convention as every other collaborator in this
// file) so these tests never attempt a real network call; a few targeted
// tests below assert it was actually invoked with the right payload.
const broadcastChatEvent = vi.fn();
vi.mock("@/lib/chat/realtimeAdmin", () => ({ broadcastChatEvent }));
// Every broadcast is deferred with next/server's after() so Vercel keeps the
// invocation alive until it settles (a bare fire-and-forget was frozen with
// the function after the response and later aborted by its own timeout).
// after() needs a request scope this test file has none of, so it's mocked
// to *capture* the callback; tests run it explicitly with flushAfterCallbacks()
// -- which also lets them assert nothing was broadcast inline.
let afterCallbacks: Array<() => unknown> = [];
const after = vi.fn((callback: () => unknown) => {
  afterCallbacks.push(callback);
});
async function flushAfterCallbacks() {
  const callbacks = afterCallbacks.splice(0);
  return Promise.allSettled(callbacks.map((cb) => cb()));
}
vi.mock("next/server", () => ({ after }));

const {
  countUnreadMessagesForUser,
  deleteMessage,
  editMessage,
  getChatImageForViewer,
  getChatRoomForAdmin,
  getChatRoomForUser,
  getChatRoomParticipantIds,
  getMessage,
  getOrCreateDirectChatRoom,
  getOrCreateOrganizationChatRoom,
  listChatRoomsForUser,
  listMessages,
  markChatRoomRead,
  markMessageNotificationsReadForChatRoom,
  sendMessage,
  toggleMessageReaction,
} = await import("./service");

const lostOwner = 1;
const foundOwner = 2;
const stranger = 999;

function postRef(overrides: Partial<Record<string, unknown>> = {}) {
  return { id: 1, userId: lostOwner, title: "지갑 분실", ...overrides };
}

// The stock room for message-level tests: LostPost id=1's owner
// (lostOwner) and foundOwner are its two participants. Phase J-2: this
// used to be a Match-based room; it's a direct room now (the only shape
// left), with the exact same two participants so every message/reaction/
// read-state test below keeps asserting on the same ids as before.
function roomForOwners(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 100,
    initiatorUserId: foundOwner,
    // Phase 12-9: always populated on the real row now -- see
    // ChatRoom.counterpartUserId's own comment. Same value
    // resolveDetailDTO/participantIdsOf used to derive on the fly from
    // directLostPost.userId, so every existing test keeps asserting on
    // the same two participants as before.
    counterpartUserId: lostOwner,
    createdAt: new Date("2026-01-01"),
    directLostPost: postRef({ id: 1, userId: lostOwner, title: "지갑 분실" }),
    directFoundPost: null,
    postType: "lost",
    postTitle: "지갑 분실",
    ...overrides,
  };
}

// Phase 10: a direct room -- `stranger` (the viewer) messaged LostPost
// id=1's owner (lostOwner) directly.
function roomDirect(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 200,
    initiatorUserId: stranger,
    counterpartUserId: lostOwner,
    createdAt: new Date("2026-01-01"),
    directLostPost: postRef({ id: 1, userId: lostOwner, title: "지갑 분실" }),
    directFoundPost: null,
    postType: "lost",
    postTitle: "지갑 분실",
    ...overrides,
  };
}

// Phase 12-11: an organization inquiry room -- `stranger` (the inquirer)
// opened it against org id 10 via LostPost id=1. counterpartUserId is
// absent (undefined, matching a real row's NULL) -- only organizationId
// identifies this as an org room, never both set at once.
function orgRoom(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 500,
    initiatorUserId: stranger,
    organizationId: 10,
    createdAt: new Date("2026-01-01"),
    directLostPost: postRef({ id: 1, userId: lostOwner, title: "지갑 분실" }),
    directFoundPost: null,
    postType: "lost",
    postTitle: "지갑 분실",
    ...overrides,
  };
}

const sender = { id: lostOwner, nickname: "닉네임", isSuspended: false, suspendedUntil: null } as unknown as User;

// Opens a room the way the admin page does: through report 5, a MESSAGE
// report whose reported message is in that room.
const adminUser = { id: 77, isAdmin: true } as unknown as User;
async function openAsAdmin(roomId: number) {
  reportTable.findUnique.mockResolvedValueOnce({ targetType: "MESSAGE", targetId: 4242 });
  message.findUnique.mockResolvedValueOnce({ chatRoomId: roomId });
  const result = await getChatRoomForAdmin(roomId, 5, adminUser);
  return result.kind === "ok" ? result.data : null;
}

beforeEach(() => {
  vi.clearAllMocks();
  afterCallbacks = [];
  sanitizeStoredImage.mockResolvedValue({ ok: true, rewritten: false });
  userTable.findUnique.mockResolvedValue({ id: foundOwner, nickname: "상대닉네임" });
  chatImageExists.mockResolvedValue(true);
  // Phase D-4: listMessages() always batches a reaction query for the
  // page it just fetched -- default to "no reactions" so every
  // pre-existing test in this file (written before reactions existed)
  // doesn't need its own irrelevant mock just to avoid this resolving to
  // undefined. Tests that actually care about reactions override this
  // with their own mockResolvedValueOnce.
  messageReaction.findMany.mockResolvedValue([]);
  // Phase N: listMessages() always looks up the counterpart's read cursor
  // -- default to "never read anything" (no ChatRead row yet) for the
  // same "pre-existing tests don't need their own irrelevant mock" reason
  // as messageReaction.findMany above. Tests that actually care about
  // readByCounterpart override this with their own mockResolvedValueOnce.
  chatRead.findUnique.mockReset().mockResolvedValue(null);
  chatRead.findMany.mockReset().mockResolvedValue([]);
  // Phase 12-11: default "this user manages no organizations" / "this org
  // has no managers" for every pre-existing (personal-chat) test in this
  // file -- tests that actually exercise organization-chat behavior
  // override this with their own mockResolvedValueOnce.
  organizationMember.findMany.mockResolvedValue([]);
  txOrganizationMemberFindMany.mockResolvedValue([]);
});

// Phase 10: mirrors legacy get_or_create_direct_chat_room()'s exact
// validation order (not suspended -> post exists -> not the post's own
// author), and its idempotent get-or-create shape (backed by ChatRoom's
// real DB unique constraint -- see the Phase 10 report for why no
// migration was needed for this).
describe("getOrCreateDirectChatRoom", () => {
  const viewer = { id: stranger, nickname: "방문자", isSuspended: false, suspendedUntil: null } as unknown as User;

  it("lets a non-owner viewer create a direct room with a LostPost's author", async () => {
    lostPostTable.findUnique.mockResolvedValueOnce({ id: 1, userId: lostOwner, title: "지갑 분실" });
    chatRoom.findUnique.mockResolvedValueOnce(null); // no existing room
    chatRoom.create.mockResolvedValueOnce({ id: 200 });
    chatRoom.findUnique.mockResolvedValueOnce(roomDirect()); // findChatRoomRow(200)
    userTable.findUnique.mockResolvedValueOnce({ id: lostOwner, nickname: "분실자" });

    const result = await getOrCreateDirectChatRoom("lost", 1, viewer);

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.data.roomType).toBe("direct");
      expect(result.data.id).toBe(200);
    }
    expect(chatRoom.create).toHaveBeenCalledWith({
      data: { directLostPostId: 1, postType: "lost", postTitle: "지갑 분실", initiatorUserId: stranger, counterpartUserId: lostOwner, viaRecommendation: false },
      select: { id: true },
    });
  });

  it("lets a non-owner viewer create a direct room with a FoundPost's author", async () => {
    foundPostTable.findUnique.mockResolvedValueOnce({ id: 5, userId: foundOwner, title: "지갑 습득" });
    chatRoom.findUnique.mockResolvedValueOnce(null);
    chatRoom.create.mockResolvedValueOnce({ id: 201 });
    chatRoom.findUnique.mockResolvedValueOnce(
      roomDirect({ id: 201, directLostPost: null, directFoundPost: postRef({ id: 5, userId: foundOwner, title: "지갑 습득" }) }),
    );

    const result = await getOrCreateDirectChatRoom("found", 5, viewer);

    expect(result.kind).toBe("ok");
    expect(chatRoom.create).toHaveBeenCalledWith({
      data: { directFoundPostId: 5, postType: "found", postTitle: "지갑 습득", initiatorUserId: stranger, counterpartUserId: foundOwner, viaRecommendation: false },
      select: { id: true },
    });
  });

  it("rejects the post's own author -- no self-chat", async () => {
    const owner = { id: lostOwner, nickname: "분실자", isSuspended: false, suspendedUntil: null } as unknown as User;
    lostPostTable.findUnique.mockResolvedValueOnce({ id: 1, userId: lostOwner, title: "지갑 분실" });

    const result = await getOrCreateDirectChatRoom("lost", 1, owner);

    expect(result).toEqual({ kind: "forbidden", reason: "self" });
    expect(chatRoom.create).not.toHaveBeenCalled();
  });

  it("rejects a suspended requester before ever looking at the post", async () => {
    const suspended = { id: stranger, nickname: "정지됨", isSuspended: true, suspendedUntil: null } as unknown as User;

    const result = await getOrCreateDirectChatRoom("lost", 1, suspended);

    expect(result).toEqual({ kind: "forbidden", reason: "suspended" });
    expect(lostPostTable.findUnique).not.toHaveBeenCalled();
    expect(chatRoom.create).not.toHaveBeenCalled();
  });

  it("returns not_found for a nonexistent post (also covers a deleted post -- same DB row absence)", async () => {
    lostPostTable.findUnique.mockResolvedValueOnce(null);

    const result = await getOrCreateDirectChatRoom("lost", 999, viewer);

    expect(result).toEqual({ kind: "not_found" });
    expect(chatRoom.create).not.toHaveBeenCalled();
  });

  it("returns the existing room instead of creating a duplicate (idempotent)", async () => {
    lostPostTable.findUnique.mockResolvedValueOnce({ id: 1, userId: lostOwner, title: "지갑 분실" });
    chatRoom.findUnique.mockResolvedValueOnce({ id: 200 }); // existing room found by the unique constraint
    chatRoom.findUnique.mockResolvedValueOnce(roomDirect()); // findChatRoomRow(200)

    const result = await getOrCreateDirectChatRoom("lost", 1, viewer);

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") expect(result.data.id).toBe(200);
    expect(chatRoom.create).not.toHaveBeenCalled();
    expect(chatRoom.findUnique).toHaveBeenNthCalledWith(1, {
      where: {
        directLostPostId_initiatorUserId_counterpartUserId: {
          directLostPostId: 1,
          initiatorUserId: stranger,
          counterpartUserId: lostOwner,
        },
      },
    });
  });

  it("resolves a concurrent duplicate-creation race by returning the winning room", async () => {
    lostPostTable.findUnique.mockResolvedValueOnce({ id: 1, userId: lostOwner, title: "지갑 분실" });
    chatRoom.findUnique.mockResolvedValueOnce(null); // no existing room seen at first
    chatRoom.create.mockRejectedValueOnce(new FakePrismaClientKnownRequestError("P2002"));
    chatRoom.findUnique.mockResolvedValueOnce({ id: 200 }); // the other request's winner
    chatRoom.findUnique.mockResolvedValueOnce(roomDirect()); // findChatRoomRow(200)

    const result = await getOrCreateDirectChatRoom("lost", 1, viewer);

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") expect(result.data.id).toBe(200);
  });

  // Requirement: "여러 번 호출해도 ChatRoom 하나만 존재" -- calling twice
  // in sequence must only ever INSERT once; the second call must take the
  // idempotent get-existing path.
  it("only ever creates one room across repeated calls for the same (post, viewer) pair", async () => {
    lostPostTable.findUnique.mockResolvedValue({ id: 1, userId: lostOwner, title: "지갑 분실" });
    chatRoom.findUnique.mockResolvedValueOnce(null);
    chatRoom.create.mockResolvedValueOnce({ id: 200 });
    chatRoom.findUnique.mockResolvedValueOnce(roomDirect());

    const first = await getOrCreateDirectChatRoom("lost", 1, viewer);

    chatRoom.findUnique.mockResolvedValueOnce({ id: 200 }); // now exists
    chatRoom.findUnique.mockResolvedValueOnce(roomDirect());

    const second = await getOrCreateDirectChatRoom("lost", 1, viewer);

    expect(first.kind).toBe("ok");
    expect(second.kind).toBe("ok");
    if (first.kind === "ok" && second.kind === "ok") {
      expect(first.data.id).toBe(second.data.id);
    }
    expect(chatRoom.create).toHaveBeenCalledTimes(1);
  });

  // Phase 12-9 §3/§4: commentId lets the counterpart be that comment's
  // own actual author instead of the post's own author -- never a raw
  // userId the client could claim.
  describe("commentId -- chat with a comment's actual author", () => {
    it("creates a room with the comment's author, not the post's author", async () => {
      lostPostTable.findUnique.mockResolvedValueOnce({ id: 1, userId: lostOwner, title: "지갑 분실" });
      commentTable.findUnique.mockResolvedValueOnce({ authorUserId: foundOwner, lostPostId: 1, foundPostId: null });
      chatRoom.findUnique.mockResolvedValueOnce(null);
      chatRoom.create.mockResolvedValueOnce({ id: 300 });
      chatRoom.findUnique.mockResolvedValueOnce(
        roomDirect({ id: 300, initiatorUserId: stranger, counterpartUserId: foundOwner }),
      );

      const result = await getOrCreateDirectChatRoom("lost", 1, viewer, 55);

      expect(result.kind).toBe("ok");
      expect(chatRoom.create).toHaveBeenCalledWith({
        data: { directLostPostId: 1, postType: "lost", postTitle: "지갑 분실", initiatorUserId: stranger, counterpartUserId: foundOwner, viaRecommendation: false },
        select: { id: true },
      });
    });

    it("rejects chatting with yourself even via a commentId (self-comment)", async () => {
      lostPostTable.findUnique.mockResolvedValueOnce({ id: 1, userId: lostOwner, title: "지갑 분실" });
      commentTable.findUnique.mockResolvedValueOnce({ authorUserId: stranger, lostPostId: 1, foundPostId: null });

      const result = await getOrCreateDirectChatRoom("lost", 1, viewer, 55);

      expect(result).toEqual({ kind: "forbidden", reason: "self" });
      expect(chatRoom.create).not.toHaveBeenCalled();
    });

    it("returns not_found for a nonexistent commentId", async () => {
      lostPostTable.findUnique.mockResolvedValueOnce({ id: 1, userId: lostOwner, title: "지갑 분실" });
      commentTable.findUnique.mockResolvedValueOnce(null);

      const result = await getOrCreateDirectChatRoom("lost", 1, viewer, 999);

      expect(result).toEqual({ kind: "not_found" });
      expect(chatRoom.create).not.toHaveBeenCalled();
    });

    it("returns not_found when the comment belongs to a different post", async () => {
      lostPostTable.findUnique.mockResolvedValueOnce({ id: 1, userId: lostOwner, title: "지갑 분실" });
      commentTable.findUnique.mockResolvedValueOnce({ authorUserId: foundOwner, lostPostId: 999, foundPostId: null });

      const result = await getOrCreateDirectChatRoom("lost", 1, viewer, 55);

      expect(result).toEqual({ kind: "not_found" });
      expect(chatRoom.create).not.toHaveBeenCalled();
    });

    it("reuses the existing room for the same (post, initiator, comment author) triple", async () => {
      lostPostTable.findUnique.mockResolvedValueOnce({ id: 1, userId: lostOwner, title: "지갑 분실" });
      commentTable.findUnique.mockResolvedValueOnce({ authorUserId: foundOwner, lostPostId: 1, foundPostId: null });
      chatRoom.findUnique.mockResolvedValueOnce({ id: 300 });
      chatRoom.findUnique.mockResolvedValueOnce(
        roomDirect({ id: 300, initiatorUserId: stranger, counterpartUserId: foundOwner }),
      );

      const result = await getOrCreateDirectChatRoom("lost", 1, viewer, 55);

      expect(result.kind).toBe("ok");
      expect(chatRoom.create).not.toHaveBeenCalled();
      expect(chatRoom.findUnique).toHaveBeenNthCalledWith(1, {
        where: {
          directLostPostId_initiatorUserId_counterpartUserId: {
            directLostPostId: 1,
            initiatorUserId: stranger,
            counterpartUserId: foundOwner,
          },
        },
      });
    });

    // A second, different commenter on the same post must get their own
    // room, never collide with (or overwrite) the first comment-author
    // room -- this is the exact bug the old (post, initiator)-only
    // uniqueness couldn't prevent.
    it("a different comment author on the same post gets a separate room", async () => {
      const thirdUser = 777;
      lostPostTable.findUnique.mockResolvedValueOnce({ id: 1, userId: lostOwner, title: "지갑 분실" });
      commentTable.findUnique.mockResolvedValueOnce({ authorUserId: thirdUser, lostPostId: 1, foundPostId: null });
      chatRoom.findUnique.mockResolvedValueOnce(null); // no existing room for (1, stranger, thirdUser)
      chatRoom.create.mockResolvedValueOnce({ id: 301 });
      chatRoom.findUnique.mockResolvedValueOnce(
        roomDirect({ id: 301, initiatorUserId: stranger, counterpartUserId: thirdUser }),
      );

      const result = await getOrCreateDirectChatRoom("lost", 1, viewer, 66);

      expect(result.kind).toBe("ok");
      expect(chatRoom.create).toHaveBeenCalledWith({
        data: { directLostPostId: 1, postType: "lost", postTitle: "지갑 분실", initiatorUserId: stranger, counterpartUserId: thirdUser, viaRecommendation: false },
        select: { id: true },
      });
    });
  });

  // Phase 12-11 §0/§18: no commentId + the post itself is organization-
  // attributed -> delegates to getOrCreateOrganizationChatRoom instead of
  // treating post.userId (the real, usually-hidden author) as the
  // counterpart.
  it("delegates to organization chat when the post has an organizationId and no commentId was given", async () => {
    lostPostTable.findUnique.mockResolvedValueOnce({ id: 1, userId: lostOwner, organizationId: 10, title: "지갑 분실" });
    organizationTable.findUnique.mockResolvedValueOnce({ status: "ACTIVE" });
    getMembership.mockResolvedValueOnce(null); // viewer isn't a member at all
    chatRoom.findUnique.mockResolvedValueOnce(null);
    txChatRoomCreate.mockResolvedValueOnce({ id: 400 });
    chatRoom.findUnique.mockResolvedValueOnce(orgRoom({ id: 400 }));
    organizationTable.findUnique.mockResolvedValueOnce({ id: 10, name: "총학생회" });
    userTable.findUnique.mockResolvedValueOnce({ id: stranger, nickname: "방문자", publicId: "pub-stranger" });

    const result = await getOrCreateDirectChatRoom("lost", 1, viewer);

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.data.roomType).toBe("organization");
      expect(result.data.counterpart).toEqual({ kind: "organization", id: 10, name: "총학생회" });
    }
    expect(commentTable.findUnique).not.toHaveBeenCalled();
  });

  // A commentId is present -- always stays personal (§4's existing rule),
  // regardless of the post's own organizationId.
  it("a commentId always stays a personal chat with the comment's real author, even on an organization post", async () => {
    lostPostTable.findUnique.mockResolvedValueOnce({ id: 1, userId: lostOwner, organizationId: 10, title: "지갑 분실" });
    commentTable.findUnique.mockResolvedValueOnce({ authorUserId: foundOwner, lostPostId: 1, foundPostId: null });
    chatRoom.findUnique.mockResolvedValueOnce(null);
    chatRoom.create.mockResolvedValueOnce({ id: 301 });
    chatRoom.findUnique.mockResolvedValueOnce(roomDirect({ id: 301 }));

    const result = await getOrCreateDirectChatRoom("lost", 1, viewer, 55);

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") expect(result.data.roomType).toBe("direct");
    expect(organizationTable.findUnique).not.toHaveBeenCalled();
    expect(chatRoom.create).toHaveBeenCalledWith({
      data: { directLostPostId: 1, postType: "lost", postTitle: "지갑 분실", initiatorUserId: stranger, counterpartUserId: foundOwner, viaRecommendation: false },
      select: { id: true },
    });
  });
});

// Phase 12-11 §0/§2/§6/§7/§9/§17/§19: "단체에 문의하기" -- the organization
// itself is the counterpart, never the post's real (usually-hidden) author.
describe("getOrCreateOrganizationChatRoom", () => {
  const inquirer = { id: stranger, nickname: "문의자", isSuspended: false, suspendedUntil: null } as unknown as User;

  it("creates a new inquiry room and notifies the org's LEADER/ADMIN, excluding the inquirer", async () => {
    organizationTable.findUnique.mockResolvedValueOnce({ status: "ACTIVE" });
    getMembership.mockResolvedValueOnce(null); // inquirer has no role in this org at all
    chatRoom.findUnique.mockResolvedValueOnce(null); // no existing room
    txChatRoomCreate.mockResolvedValueOnce({ id: 500 });
    chatRoom.findUnique.mockResolvedValueOnce(orgRoom({ id: 500 }));
    organizationTable.findUnique.mockResolvedValueOnce({ id: 10, name: "총학생회" });
    userTable.findUnique.mockResolvedValueOnce({ id: stranger, nickname: "문의자", publicId: "pub-stranger" });

    const result = await getOrCreateOrganizationChatRoom("lost", 1, inquirer, 10, "우산");

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.data.roomType).toBe("organization");
      expect(result.data.id).toBe(500);
      expect(result.data.counterpart).toEqual({ kind: "organization", id: 10, name: "총학생회" });
    }
    expect(txChatRoomCreate).toHaveBeenCalledWith({
      data: { directLostPostId: 1, postType: "lost", postTitle: "우산", initiatorUserId: stranger, organizationId: 10, viaRecommendation: false },
      select: { id: true },
    });
    expect(fanOutToOrganizationManagers).toHaveBeenCalledWith(expect.anything(), {
      organizationId: 10,
      excludeUserId: stranger,
      type: "ORGANIZATION_CHAT_RECEIVED",
      title: expect.any(String),
      content: expect.any(String),
      relatedType: "organization_chat_room",
      relatedId: 500,
    });
  });

  it("reuses the existing room for the same (user, org, post) instead of creating a duplicate -- and does not re-notify", async () => {
    organizationTable.findUnique.mockResolvedValueOnce({ status: "ACTIVE" });
    getMembership.mockResolvedValueOnce(null);
    chatRoom.findUnique.mockResolvedValueOnce({ id: 500 }); // existing room found by the unique constraint
    chatRoom.findUnique.mockResolvedValueOnce(orgRoom({ id: 500 }));
    organizationTable.findUnique.mockResolvedValueOnce({ id: 10, name: "총학생회" });
    userTable.findUnique.mockResolvedValueOnce({ id: stranger, nickname: "문의자", publicId: "pub-stranger" });

    const result = await getOrCreateOrganizationChatRoom("lost", 1, inquirer, 10, "우산");

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") expect(result.data.id).toBe(500);
    expect(txChatRoomCreate).not.toHaveBeenCalled();
    expect(fanOutToOrganizationManagers).not.toHaveBeenCalled();
  });

  // §7: same user + same org, but a *different* post -- a separate room,
  // never reused (their unique-constraint where clause differs by
  // directLostPostId, so this is exercised by construction; asserted here
  // for the record).
  it("a different post for the same (user, org) creates a separate room", async () => {
    organizationTable.findUnique.mockResolvedValueOnce({ status: "ACTIVE" });
    getMembership.mockResolvedValueOnce(null);
    chatRoom.findUnique.mockResolvedValueOnce(null);
    txChatRoomCreate.mockResolvedValueOnce({ id: 501 });
    chatRoom.findUnique.mockResolvedValueOnce(orgRoom({ id: 501, directLostPost: postRef({ id: 2 }) }));
    organizationTable.findUnique.mockResolvedValueOnce({ id: 10, name: "총학생회" });
    userTable.findUnique.mockResolvedValueOnce({ id: stranger, nickname: "문의자", publicId: "pub-stranger" });

    const result = await getOrCreateOrganizationChatRoom("lost", 2, inquirer, 10, "우산");

    expect(result.kind).toBe("ok");
    expect(chatRoom.findUnique).toHaveBeenNthCalledWith(1, {
      where: {
        directLostPostId_initiatorUserId_organizationId: {
          directLostPostId: 2,
          initiatorUserId: stranger,
          organizationId: 10,
        },
      },
    });
  });

  it("blocks a new inquiry on an INACTIVE (closed) organization", async () => {
    organizationTable.findUnique.mockResolvedValueOnce({ status: "INACTIVE" });

    const result = await getOrCreateOrganizationChatRoom("lost", 1, inquirer, 10, "우산");

    expect(result).toEqual({ kind: "inactive_organization" });
    expect(chatRoom.create).not.toHaveBeenCalled();
    expect(txChatRoomCreate).not.toHaveBeenCalled();
  });

  it("blocks a LEADER of this exact organization from inquiring with their own org", async () => {
    organizationTable.findUnique.mockResolvedValueOnce({ status: "ACTIVE" });
    getMembership.mockResolvedValueOnce({ id: 1, organizationId: 10, userId: stranger, role: "LEADER" });

    const result = await getOrCreateOrganizationChatRoom("lost", 1, inquirer, 10, "우산");

    expect(result).toEqual({ kind: "forbidden", reason: "organization_manager" });
    expect(txChatRoomCreate).not.toHaveBeenCalled();
  });

  it("blocks an ADMIN of this exact organization from inquiring with their own org", async () => {
    organizationTable.findUnique.mockResolvedValueOnce({ status: "ACTIVE" });
    getMembership.mockResolvedValueOnce({ id: 1, organizationId: 10, userId: stranger, role: "ADMIN" });

    const result = await getOrCreateOrganizationChatRoom("lost", 1, inquirer, 10, "우산");

    expect(result).toEqual({ kind: "forbidden", reason: "organization_manager" });
    expect(txChatRoomCreate).not.toHaveBeenCalled();
  });

  // §2: a plain MEMBER (not LEADER/ADMIN) is explicitly allowed to inquire
  // -- membership never restricts who can reach the org, only managing it.
  it("allows a plain MEMBER of the organization to inquire", async () => {
    organizationTable.findUnique.mockResolvedValueOnce({ status: "ACTIVE" });
    getMembership.mockResolvedValueOnce({ id: 1, organizationId: 10, userId: stranger, role: "MEMBER" });
    chatRoom.findUnique.mockResolvedValueOnce(null);
    txChatRoomCreate.mockResolvedValueOnce({ id: 502 });
    chatRoom.findUnique.mockResolvedValueOnce(orgRoom({ id: 502 }));
    organizationTable.findUnique.mockResolvedValueOnce({ id: 10, name: "총학생회" });
    userTable.findUnique.mockResolvedValueOnce({ id: stranger, nickname: "문의자", publicId: "pub-stranger" });

    const result = await getOrCreateOrganizationChatRoom("lost", 1, inquirer, 10, "우산");

    expect(result.kind).toBe("ok");
    expect(txChatRoomCreate).toHaveBeenCalled();
  });

  it("rejects a suspended requester before ever looking at the organization", async () => {
    const suspended = { id: stranger, nickname: "정지됨", isSuspended: true, suspendedUntil: null } as unknown as User;

    const result = await getOrCreateOrganizationChatRoom("lost", 1, suspended, 10, "우산");

    expect(result).toEqual({ kind: "forbidden", reason: "suspended" });
    expect(organizationTable.findUnique).not.toHaveBeenCalled();
  });
});

describe("getChatRoomForUser", () => {
  it("returns not_found for a nonexistent room", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(null);
    expect(await getChatRoomForUser(999, lostOwner)).toEqual({ kind: "not_found" });
  });

  it("rejects a user who isn't a participant (A's room ID known by B)", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());

    const result = await getChatRoomForUser(100, stranger);

    expect(result).toEqual({ kind: "forbidden" });
  });

  it("returns the room for an actual participant", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());

    const result = await getChatRoomForUser(100, lostOwner);

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") expect(result.data.counterpart.id).toBe(foundOwner);
  });

  // Phase 10: direct rooms go through the same access-control path.
  it("returns a direct room for the initiator", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomDirect());
    userTable.findUnique.mockResolvedValueOnce({ id: lostOwner, nickname: "분실자" });

    const result = await getChatRoomForUser(200, stranger);

    expect(result.kind).toBe("ok");
    if (result.kind === "ok" && result.data.roomType === "direct") {
      expect(result.data.counterpart.id).toBe(lostOwner);
      expect(result.data.post.id).toBe(1);
    }
  });

  it("returns a direct room for the post's author (the other participant)", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomDirect());
    userTable.findUnique.mockResolvedValueOnce({ id: stranger, nickname: "방문자" });

    const result = await getChatRoomForUser(200, lostOwner);

    expect(result.kind).toBe("ok");
    if (result.kind === "ok" && result.data.roomType === "direct") {
      expect(result.data.counterpart.id).toBe(stranger);
    }
  });

  it("rejects a third party for a direct room", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomDirect());

    const result = await getChatRoomForUser(200, 12345);

    expect(result).toEqual({ kind: "forbidden" });
  });

  // Phase 12-11 §15/§16/§24 (tests 5-10): organization room access is
  // dynamic -- the inquirer, or a *current* LEADER/ADMIN of the room's own
  // organization (never a fixed list stored on the room). Each test below
  // re-fetches the room fresh (findChatRoomRow) and re-derives membership
  // fresh (organizationMember.findMany), exactly as the real request path
  // does -- nothing here is cached or trusted from the client.
  describe("organization room access", () => {
    it("the inquirer can access their own inquiry room", async () => {
      chatRoom.findUnique.mockResolvedValueOnce(orgRoom());
      organizationMember.findMany.mockResolvedValueOnce([]); // org has no managers yet
      organizationTable.findUnique.mockResolvedValueOnce({ id: 10, name: "총학생회" });
      userTable.findUnique.mockResolvedValueOnce({ id: stranger, nickname: "문의자", publicId: "pub-stranger" });

      const result = await getChatRoomForUser(500, stranger);

      expect(result.kind).toBe("ok");
      if (result.kind === "ok") expect(result.data.counterpart).toEqual({ kind: "organization", id: 10, name: "총학생회" });
    });

    it("a LEADER of the room's organization can access it", async () => {
      const leaderId = 42;
      chatRoom.findUnique.mockResolvedValueOnce(orgRoom());
      organizationMember.findMany.mockResolvedValueOnce([{ userId: leaderId }]);
      organizationTable.findUnique.mockResolvedValueOnce({ id: 10, name: "총학생회" });
      userTable.findUnique.mockResolvedValueOnce({ id: stranger, nickname: "문의자", publicId: "pub-stranger" });

      const result = await getChatRoomForUser(500, leaderId);

      expect(result.kind).toBe("ok");
      expect(organizationMember.findMany).toHaveBeenCalledWith({
        where: { organizationId: 10, role: { in: ["LEADER", "ADMIN"] } },
        select: { userId: true },
      });
    });

    it("an ADMIN of the room's organization can access it", async () => {
      const adminId = 43;
      chatRoom.findUnique.mockResolvedValueOnce(orgRoom());
      organizationMember.findMany.mockResolvedValueOnce([{ userId: adminId }]);
      organizationTable.findUnique.mockResolvedValueOnce({ id: 10, name: "총학생회" });
      userTable.findUnique.mockResolvedValueOnce({ id: stranger, nickname: "문의자", publicId: "pub-stranger" });

      const result = await getChatRoomForUser(500, adminId);

      expect(result.kind).toBe("ok");
    });

    it("a plain MEMBER of the room's organization cannot access it", async () => {
      const memberId = 44;
      chatRoom.findUnique.mockResolvedValueOnce(orgRoom());
      // The org's manager query never returns a plain MEMBER -- it filters
      // role IN (LEADER, ADMIN) at the DB level, so a MEMBER never appears
      // in this set even though they belong to the organization.
      organizationMember.findMany.mockResolvedValueOnce([]);

      const result = await getChatRoomForUser(500, memberId);

      expect(result).toEqual({ kind: "forbidden" });
    });

    it("a manager of a *different* organization cannot access this room", async () => {
      const otherOrgManagerId = 45;
      chatRoom.findUnique.mockResolvedValueOnce(orgRoom()); // organizationId: 10
      // This org's (id 10) own manager list doesn't include id 45 -- they
      // manage some *other* organization, which is never even queried
      // here (the check is scoped to this room's own organizationId).
      organizationMember.findMany.mockResolvedValueOnce([]);

      const result = await getChatRoomForUser(500, otherOrgManagerId);

      expect(result).toEqual({ kind: "forbidden" });
      expect(organizationMember.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ organizationId: 10 }) }),
      );
    });
  });
});

// Phase 11-1: admin-only read view. Admin chat access Phase: only through a
// MESSAGE report whose reported message is in that room, and every view is
// written to AdminAccessLog.
describe("getChatRoomForAdmin", () => {
  it("returns not_found for a nonexistent room", async () => {
    reportTable.findUnique.mockResolvedValueOnce({ targetType: "MESSAGE", targetId: 4242 });
    message.findUnique.mockResolvedValueOnce({ chatRoomId: 999 });
    chatRoom.findUnique.mockResolvedValueOnce(null);
    expect(await getChatRoomForAdmin(999, 5, adminUser)).toEqual({ kind: "not_found" });
  });

  it("logs the admin, room and report before returning the room", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findMany.mockResolvedValueOnce([]);

    expect(await openAsAdmin(100)).not.toBeNull();
    expect(adminAccessLog.create).toHaveBeenCalledWith({
      data: { adminUserId: 77, resource: "chat_room", chatRoomId: 100, reportId: 5 },
    });
  });

  it("refuses a report whose reported message is in a different room (room-id swap)", async () => {
    reportTable.findUnique.mockResolvedValueOnce({ targetType: "MESSAGE", targetId: 4242 });
    message.findUnique.mockResolvedValueOnce({ chatRoomId: 555 });

    expect(await getChatRoomForAdmin(100, 5, adminUser)).toEqual({ kind: "forbidden" });
    expect(chatRoom.findUnique).not.toHaveBeenCalled();
    expect(adminAccessLog.create).not.toHaveBeenCalled();
  });

  it("refuses a report that isn't about a message (post / comment / user report ids)", async () => {
    for (const targetType of ["POST", "COMMENT", "USER"]) {
      reportTable.findUnique.mockResolvedValueOnce({ targetType, targetId: 100 });
      expect(await getChatRoomForAdmin(100, 5, adminUser)).toEqual({ kind: "forbidden" });
    }
    expect(adminAccessLog.create).not.toHaveBeenCalled();
  });

  it("refuses a report id that doesn't exist, and a reported message that no longer exists", async () => {
    reportTable.findUnique.mockResolvedValueOnce(null);
    expect(await getChatRoomForAdmin(100, 5, adminUser)).toEqual({ kind: "forbidden" });
    reportTable.findUnique.mockResolvedValueOnce({ targetType: "MESSAGE", targetId: 4242 });
    message.findUnique.mockResolvedValueOnce(null);
    expect(await getChatRoomForAdmin(100, 5, adminUser)).toEqual({ kind: "forbidden" });
  });

  it("refuses a non-admin even with a valid report", async () => {
    expect(await getChatRoomForAdmin(100, 5, sender)).toEqual({ kind: "forbidden" });
    expect(reportTable.findUnique).not.toHaveBeenCalled();
  });

  it("returns both participants and every message, for a non-participant admin", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    userTable.findUnique
      .mockResolvedValueOnce({ id: lostOwner, nickname: "분실자", publicId: "pub-1" })
      .mockResolvedValueOnce({ id: foundOwner, nickname: "습득자", publicId: "pub-2" });
    message.findMany.mockResolvedValueOnce([
      {
        id: 1,
        senderUserId: lostOwner,
        content: "안녕하세요",
        imagePath: null,
        hiddenAt: null,
        hiddenByUserId: null,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        sender: { nickname: "분실자" },
      },
    ]);

    const room = await openAsAdmin(100);

    expect(room).not.toBeNull();
    expect(room?.post).toEqual({ id: 1, type: "lost", title: "지갑 분실", deleted: false });
    expect(room?.participants).toEqual([
      { id: lostOwner, nickname: "분실자", publicId: "pub-1" },
      { id: foundOwner, nickname: "습득자", publicId: "pub-2" },
    ]);
    expect(room?.messages).toEqual([
      {
        id: 1,
        senderUserId: lostOwner,
        senderNickname: "분실자",
        content: "안녕하세요",
        imageUrl: null,
        isDeleted: false,
        createdAt: new Date("2026-01-01T00:00:00Z"),
      },
    ]);
  });

  // Same masking rule every other read path in this file already follows
  // -- a self-deleted or admin-hidden message's real content never
  // reaches this DTO either, even for an admin browsing for context.
  it("masks a hidden message's content the same way listMessages does", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    userTable.findUnique
      .mockResolvedValueOnce({ id: lostOwner, nickname: "분실자", publicId: "pub-1" })
      .mockResolvedValueOnce({ id: foundOwner, nickname: "습득자", publicId: "pub-2" });
    message.findMany.mockResolvedValueOnce([
      {
        id: 2,
        senderUserId: lostOwner,
        content: "삭제될 내용",
        imagePath: "chat/100/photo.jpg",
        hiddenAt: new Date("2026-01-02T00:00:00Z"),
        hiddenByUserId: lostOwner,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        sender: { nickname: "분실자" },
      },
    ]);

    const room = await openAsAdmin(100);

    expect(room?.messages[0]).toMatchObject({
      content: "삭제된 메시지입니다.",
      imageUrl: null,
      isDeleted: true,
    });
  });
});

// Phase D-2: the shared helper report/service.ts's message-report
// membership check calls -- same findChatRoomRow + participantIdsOf
// funnel getChatRoomForUser above already exercises, just returning the
// raw Set (or null) instead of a full DTO/mutation-result.
describe("getChatRoomParticipantIds", () => {
  it("returns null for a nonexistent room", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(null);
    expect(await getChatRoomParticipantIds(999)).toBeNull();
  });

  it("returns both participants of a room the post's owner initiated against another owner", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());

    const ids = await getChatRoomParticipantIds(100);

    expect(ids).toEqual(new Set([lostOwner, foundOwner]));
  });

  it("returns both participants of a direct room", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomDirect());

    const ids = await getChatRoomParticipantIds(200);

    expect(ids).toEqual(new Set([lostOwner, stranger]));
  });
});

describe("listChatRoomsForUser", () => {
  // Phase J-2: one query now (the Match-room query went with the Match
  // domain) -- rooms are scoped to "the user is the initiator, or owns the
  // post the room is about".
  it("scopes the room query to rooms where the user is the initiator or the post's owner, and that have at least one message", async () => {
    chatRoom.findMany.mockResolvedValueOnce([]);

    await listChatRoomsForUser(lostOwner);

    expect(chatRoom.findMany).toHaveBeenCalledTimes(1);
    expect(chatRoom.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [{ initiatorUserId: lostOwner }, { counterpartUserId: lostOwner }],
          messages: { some: {} },
        },
      }),
    );
  });

  it("returns every room the user participates in (the DB query itself already excludes messageless rooms)", async () => {
    chatRoom.findMany.mockResolvedValueOnce([
      { ...roomForOwners(), messages: [{ content: "안녕하세요", createdAt: new Date(), hiddenAt: null }] },
      { ...roomDirect(), messages: [{ content: "네 안녕하세요", createdAt: new Date(), hiddenAt: null }] },
    ]);

    const results = await listChatRoomsForUser(lostOwner);

    expect(results).toHaveLength(2);
    expect(results.map((r) => r.roomType)).toEqual(["direct", "direct"]);
    expect(results.map((r) => r.id).sort()).toEqual([100, 200]);
  });

  // 채팅 탭 UX Phase: the actual exclusion happens in the `messages: {
  // some: {} }` WHERE clause above (the mock never even returns a
  // messageless room, matching what the real DB query would do) -- this
  // test instead pins that every *returned* room's lastMessage is
  // populated, never null, now that a messageless room can no longer
  // reach this point.
  it("always resolves a non-null lastMessage, since every returned room has at least one message", async () => {
    const sentAt = new Date("2026-01-01T00:00:00.000Z");
    chatRoom.findMany.mockResolvedValueOnce([
      { ...roomDirect(), messages: [{ content: "첫 메시지", createdAt: sentAt, hiddenAt: null }] },
    ]);

    const results = await listChatRoomsForUser(lostOwner);

    expect(results[0].lastMessage).toEqual({ content: "첫 메시지", createdAt: sentAt });
  });
});

// Phase 17: Navigation's chat-unread badge.
describe("countUnreadMessagesForUser", () => {
  it("returns 0 without querying messages when the user has no rooms at all", async () => {
    chatRoom.findMany.mockResolvedValueOnce([]);

    const count = await countUnreadMessagesForUser(lostOwner);

    expect(count).toBe(0);
    expect($queryRaw).not.toHaveBeenCalled();
  });

  // Phase N: the threshold is now requesterId's own ChatRead cursor (a
  // LEFT JOIN, since a never-opened room has no ChatRead row yet -- see
  // countUnreadMessagesForUser's own comment), so this is a single raw
  // query rather than a plain prisma.message.count() with one fixed
  // readAt: null condition.
  it("counts unread messages across the user's rooms via the cursor-aware raw query", async () => {
    chatRoom.findMany.mockResolvedValueOnce([{ id: 1 }, { id: 2 }]);
    $queryRaw.mockResolvedValueOnce([{ count: BigInt(3) }]);

    const count = await countUnreadMessagesForUser(lostOwner);

    expect(count).toBe(3);
    expect($queryRaw).toHaveBeenCalledTimes(1);
  });

  it("returns 0 when the raw query yields no rows", async () => {
    chatRoom.findMany.mockResolvedValueOnce([{ id: 1 }]);
    $queryRaw.mockResolvedValueOnce([]);

    const count = await countUnreadMessagesForUser(lostOwner);

    expect(count).toBe(0);
  });
});

describe("listMessages", () => {
  it("returns not_found for a nonexistent room", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(null);
    expect(await listMessages(999, lostOwner)).toEqual({ kind: "not_found" });
  });

  it("rejects a non-participant (A's room ID known by B)", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());

    const result = await listMessages(100, stranger);

    expect(result).toEqual({ kind: "forbidden" });
    expect(message.findMany).not.toHaveBeenCalled();
  });

  it("returns messages oldest-first even though the DB query orders newest-first", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findMany.mockResolvedValueOnce([
      { id: 3, senderUserId: lostOwner, content: "c3", createdAt: new Date(), readAt: null, hiddenAt: null, sender: { nickname: "n" } },
      { id: 2, senderUserId: foundOwner, content: "c2", createdAt: new Date(), readAt: null, hiddenAt: null, sender: { nickname: "n" } },
      { id: 1, senderUserId: lostOwner, content: "c1", createdAt: new Date(), readAt: null, hiddenAt: null, sender: { nickname: "n" } },
    ]);

    const result = await listMessages(100, lostOwner);

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") expect(result.data.items.map((m) => m.id)).toEqual([1, 2, 3]);
  });

  it("marks isMine relative to the requester", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findMany.mockResolvedValueOnce([
      { id: 1, senderUserId: lostOwner, content: "c1", createdAt: new Date(), readAt: null, hiddenAt: null, sender: { nickname: "n" } },
    ]);

    const result = await listMessages(100, lostOwner);

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") expect(result.data.items[0].isMine).toBe(true);
  });

  // Phase N
  it("computes readByCounterpart from the *other* participant's cursor, never the requester's own", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findMany.mockResolvedValueOnce([
      { id: 1, senderUserId: lostOwner, content: "c1", createdAt: new Date(), readAt: null, hiddenAt: null, sender: { nickname: "n" } },
      { id: 2, senderUserId: lostOwner, content: "c2", createdAt: new Date(), readAt: null, hiddenAt: null, sender: { nickname: "n" } },
    ]);
    chatRead.findMany.mockResolvedValueOnce([{userId:foundOwner,lastReadMessageId:1}]);

    const result = await listMessages(100, lostOwner);

    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(chatRead.findMany).toHaveBeenCalledWith({
      where: {chatRoomId:100,userId:{in:[foundOwner]}},
      select: { userId:true,lastReadMessageId: true },
    });
    const byId = new Map(result.data.items.map((m) => [m.id, m.readByCounterpart]));
    expect(byId.get(1)).toBe(true); // id 1 <= cursor 1
    expect(byId.get(2)).toBe(false); // id 2 > cursor 1
  });

  it("treats a missing ChatRead row (room never opened by the counterpart) as fully unread", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findMany.mockResolvedValueOnce([
      { id: 1, senderUserId: lostOwner, content: "c1", createdAt: new Date(), readAt: null, hiddenAt: null, sender: { nickname: "n" } },
    ]);
    chatRead.findMany.mockResolvedValueOnce([]);

    const result = await listMessages(100, lostOwner);

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") expect(result.data.items[0].readByCounterpart).toBe(false);
  });

  // Phase N: verified for real against the live (not-yet-migrated)
  // production DB during this phase's own implementation -- the ChatRead
  // table genuinely doesn't exist there yet (migration deliberately not
  // applied this phase), and listMessages() must keep working regardless,
  // same "never let a missing/broken piece take down the whole feature"
  // rule the read-marking calls in the API route already followed.
  it("degrades to readByCounterpart: false for everyone, without throwing, if the ChatRead lookup itself fails", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findMany.mockResolvedValueOnce([
      { id: 1, senderUserId: lostOwner, content: "c1", createdAt: new Date(), readAt: null, hiddenAt: null, sender: { nickname: "n" } },
    ]);
    chatRead.findMany.mockRejectedValueOnce(new Error('The table "public.ChatRead" does not exist'));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await listMessages(100, lostOwner);

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") expect(result.data.items[0].readByCounterpart).toBe(false);
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("masks hidden message content", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findMany.mockResolvedValueOnce([
      { id: 1, senderUserId: foundOwner, content: "real content", createdAt: new Date(), readAt: null, hiddenAt: new Date(), sender: { nickname: "n" } },
    ]);

    const result = await listMessages(100, lostOwner);

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") expect(result.data.items[0].content).toBe("[관리자에 의해 숨겨진 메시지입니다.]");
  });

  // Phase 28-3
  it("serves an image message through the access-checked image endpoint", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findMany.mockResolvedValueOnce([
      {
        id: 1,
        senderUserId: lostOwner,
        content: "",
        imagePath: "chat/100/y.jpg",
        createdAt: new Date(),
        readAt: null,
        hiddenAt: null,
        sender: { nickname: "n" },
      },
    ]);

    const result = await listMessages(100, lostOwner);

    expect(result.kind).toBe("ok");
    // Clients get our access-checked endpoint, never the Storage path.
    if (result.kind === "ok") expect(result.data.items[0].imageUrl).toBe("/api/chat/100/messages/1/image");
  });

  it("masks a hidden message's image too, not just its text", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findMany.mockResolvedValueOnce([
      {
        id: 1,
        senderUserId: foundOwner,
        content: "real content",
        imagePath: "chat/100/y.jpg",
        createdAt: new Date(),
        readAt: null,
        hiddenAt: new Date(),
        sender: { nickname: "n" },
      },
    ]);

    const result = await listMessages(100, lostOwner);

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") expect(result.data.items[0].imageUrl).toBeNull();
  });

  // Phase D-3
  it("includes a masked preview of the replied-to message when it's hidden", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findMany.mockResolvedValueOnce([
      {
        id: 2,
        senderUserId: lostOwner,
        content: "네 맞아요",
        createdAt: new Date(),
        readAt: null,
        hiddenAt: null,
        sender: { nickname: "n" },
        replyToMessage: {
          id: 1,
          content: "원본 내용",
          imagePath: null,
          hiddenAt: new Date(),
          // Admin-hidden, not self-deleted: hiddenByUserId (an admin, here
          // just any id distinct from the sender) differs from
          // senderUserId -- see maskedContent()'s own disambiguation.
          hiddenByUserId: 42,
          senderUserId: foundOwner,
          sender: { nickname: "상대방" },
        },
      },
    ]);

    const result = await listMessages(100, lostOwner);

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.data.items[0].replyTo).toEqual({
        id: 1,
        senderNickname: "상대방",
        content: "[관리자에 의해 숨겨진 메시지입니다.]",
        hasImage: false,
      });
    }
  });

  // Phase D-4
  it("groups reaction rows into one summary per distinct emoji, marking which are the requester's own", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findMany.mockResolvedValueOnce([
      { id: 1, senderUserId: lostOwner, content: "c1", createdAt: new Date(), readAt: null, hiddenAt: null, sender: { nickname: "n" } },
    ]);
    messageReaction.findMany.mockResolvedValueOnce([
      { messageId: 1, emoji: "👍", userId: lostOwner },
      { messageId: 1, emoji: "👍", userId: foundOwner },
      { messageId: 1, emoji: "❤️", userId: foundOwner },
    ]);

    const result = await listMessages(100, lostOwner);

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.data.items[0].reactions).toEqual([
        { emoji: "👍", count: 2, reactedByMe: true },
        { emoji: "❤️", count: 1, reactedByMe: false },
      ]);
    }
  });

  it("returns an empty reactions array for a message nobody reacted to", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findMany.mockResolvedValueOnce([
      { id: 1, senderUserId: lostOwner, content: "c1", createdAt: new Date(), readAt: null, hiddenAt: null, sender: { nickname: "n" } },
    ]);
    messageReaction.findMany.mockResolvedValueOnce([]);

    const result = await listMessages(100, lostOwner);

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") expect(result.data.items[0].reactions).toEqual([]);
  });

  it("reports hasMore via the limit+1 lookahead", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    const rows = Array.from({ length: 51 }, (_, i) => ({
      id: i + 1,
      senderUserId: lostOwner,
      content: `m${i}`,
      createdAt: new Date(),
      readAt: null,
      hiddenAt: null,
      sender: { nickname: "n" },
    }));
    message.findMany.mockResolvedValueOnce(rows);

    const result = await listMessages(100, lostOwner);

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.data.items).toHaveLength(50);
      expect(result.data.hasMore).toBe(true);
    }
  });

  it("passes the `before` cursor through as an id filter", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findMany.mockResolvedValueOnce([]);

    await listMessages(100, lostOwner, 50);

    expect(message.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { chatRoomId: 100, id: { lt: 50 } } }),
    );
  });
});

// Phase N: replaces the old markMessagesAsRead (bulk-UPDATE-every-
// unread-message) with a single upsert of the requester's own read
// cursor, advanced to the room's current latest message id.
describe("markChatRoomRead", () => {
  it("rejects a non-participant", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());

    const result = await markChatRoomRead(100, stranger);

    expect(result).toEqual({ kind: "forbidden" });
    expect(chatRead.upsert).not.toHaveBeenCalled();
  });

  it("is a no-op (no ChatRead row written) when the room has no messages yet", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findFirst.mockResolvedValueOnce(null);

    const result = await markChatRoomRead(100, lostOwner);

    expect(result).toEqual({ kind: "ok", data: { lastReadMessageId: null } });
    expect(chatRead.upsert).not.toHaveBeenCalled();
    expect(broadcastChatEvent).not.toHaveBeenCalled();
    expect(after).not.toHaveBeenCalled();
  });

  it("advances the requester's own cursor to the room's latest message id", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findFirst.mockResolvedValueOnce({ id: 42 });
    $queryRaw.mockResolvedValueOnce([{last_read_message_id:42}]);

    const result = await markChatRoomRead(100, lostOwner);

    expect(result).toEqual({ kind: "ok", data: { lastReadMessageId: 42 } });
    expect($queryRaw.mock.calls.at(-1)!.slice(1)).toEqual([100,lostOwner,42]);
    expect($queryRaw.mock.calls.at(-1)![0].join(" ")).toContain('COALESCE("ChatRead".last_read_message_id,0)<EXCLUDED.last_read_message_id');
  });

  it("broadcasts a content-free 'read' event with the requester's id and new cursor", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findFirst.mockResolvedValueOnce({ id: 42 });
    $queryRaw.mockResolvedValueOnce([{last_read_message_id:42}]);

    await markChatRoomRead(100, lostOwner);

    expect(broadcastChatEvent).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledTimes(1);
    await flushAfterCallbacks();
    expect(broadcastChatEvent).toHaveBeenCalledWith(100, {
      event: "read",
      payload: { userId: lostOwner, lastReadMessageId: 42 },
    });
  });
  it("caps the cursor at upToMessageId (P-3: never marks a message the reader has not been shown)", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findFirst.mockResolvedValueOnce({ id: 40 });
    $queryRaw.mockResolvedValueOnce([{last_read_message_id:40}]);

    const result = await markChatRoomRead(100, lostOwner, 40);

    expect(message.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { chatRoomId: 100, id: { lte: 40 } } }));
    expect(result).toEqual({ kind: "ok", data: { lastReadMessageId: 40 } });
    expect($queryRaw.mock.calls.at(-1)!.slice(1)).toEqual([100,lostOwner,40]);
  });
  it("rejects a non-participant even with upToMessageId", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    expect(await markChatRoomRead(100, stranger, 40)).toEqual({ kind: "forbidden" });
    expect(message.findFirst).not.toHaveBeenCalled();
  });
  it("does not rewrite or broadcast an unchanged/older cursor",async()=>{
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());message.findFirst.mockResolvedValueOnce({id:42});
    $queryRaw.mockResolvedValueOnce([]);chatRead.findUnique.mockResolvedValueOnce({lastReadMessageId:50});
    expect(await markChatRoomRead(100,lostOwner)).toEqual({kind:"ok",data:{lastReadMessageId:50}});
    expect(after).not.toHaveBeenCalled();expect(broadcastChatEvent).not.toHaveBeenCalled();
  });
});

describe("markMessageNotificationsReadForChatRoom", () => {
  it("rejects a non-participant", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());

    const result = await markMessageNotificationsReadForChatRoom(100, stranger);

    expect(result).toEqual({ kind: "forbidden" });
  });

  it("with upToMessageId, only notifications for messages up to that id (P-3)", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findMany.mockResolvedValueOnce([{ id: 1 }]);
    notification.updateMany.mockResolvedValueOnce({ count: 1 });

    await markMessageNotificationsReadForChatRoom(100, lostOwner, 1);

    expect(message.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { chatRoomId: 100, id: { lte: 1 } } }));
  });

  it("scopes the update to the requester's own message-type notifications for this room's messages", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findMany.mockResolvedValueOnce([{ id: 1 }, { id: 2 }]);
    notification.updateMany.mockResolvedValueOnce({ count: 1 });

    const result = await markMessageNotificationsReadForChatRoom(100, lostOwner);

    expect(result).toEqual({ kind: "ok", data: { count: 1 } });
    expect(notification.updateMany).toHaveBeenCalledWith({
      where: {
        userId: lostOwner,
        type: "MESSAGE",
        relatedType: "message",
        relatedId: { in: [1, 2] },
        isRead: false,
      },
      data: { isRead: true },
    });
  });
});

describe("sendMessage", () => {
  it("returns not_found for a nonexistent room", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(null);
    expect(await sendMessage(999, sender, "안녕")).toEqual({ kind: "not_found" });
  });

  it("rejects a non-participant (A's room ID known by B)", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    const strangerUser = { ...sender, id: stranger } as unknown as User;

    const result = await sendMessage(100, strangerUser, "안녕");

    expect(result).toEqual({ kind: "forbidden" });
    expect($transaction).not.toHaveBeenCalled();
  });

  it("rejects a suspended participant", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    const suspended = { ...sender, isSuspended: true } as unknown as User;

    const result = await sendMessage(100, suspended, "안녕");

    expect(result).toEqual({ kind: "forbidden", reason: "suspended" });
    expect($transaction).not.toHaveBeenCalled();
  });

  it("rejects a blank/whitespace-only message", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());

    const result = await sendMessage(100, sender, "   ");

    expect(result).toEqual({ kind: "invalid_content" });
    expect($transaction).not.toHaveBeenCalled();
  });

  it("sets the sender to the authenticated user, never a caller-supplied id", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    txMessageCreate.mockResolvedValueOnce({
      id: 1,
      senderUserId: lostOwner,
      content: "안녕하세요",
      createdAt: new Date(),
      readAt: null,
      sender: { nickname: "닉네임" },
    });

    const result = await sendMessage(100, sender, "안녕하세요");

    expect(result.kind).toBe("ok");
    expect(txMessageCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ senderUserId: lostOwner }) }),
    );
  });

  it("notifies the other participant, not the sender", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    txMessageCreate.mockResolvedValueOnce({
      id: 1,
      senderUserId: lostOwner,
      content: "안녕하세요",
      createdAt: new Date(),
      readAt: null,
      sender: { nickname: "닉네임" },
    });

    await sendMessage(100, sender, "안녕하세요");

    expect(txNotificationCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ userId: foundOwner, relatedId: 1 }) }),
    );
  });

  // Phase 12-11 §12/§24 (test 16): a message inside an *existing* org
  // inquiry room never fans a Notification out to every LEADER/ADMIN --
  // that's the room-creation-time "new inquiry" event, not a per-message
  // one. Only the single inquirer (never the whole manager roster) is
  // ever notified from sendMessage, and only when a manager is the one
  // replying.
  describe("organization room notifications", () => {
    it("a manager replying notifies only the inquirer, never fans out to every manager", async () => {
      const managerId = 42;
      const manager = { id: managerId, nickname: "담당자", isSuspended: false, suspendedUntil: null } as unknown as User;
      chatRoom.findUnique.mockResolvedValueOnce(orgRoom()); // initiatorUserId: stranger, organizationId: 10
      organizationMember.findMany.mockResolvedValueOnce([{ userId: managerId }]);
      txMessageCreate.mockResolvedValueOnce({
        id: 9,
        senderUserId: managerId,
        content: "안녕하세요, 무엇을 도와드릴까요?",
        createdAt: new Date(),
        readAt: null,
        sender: { nickname: "담당자" },
      });

      const result = await sendMessage(500, manager, "안녕하세요, 무엇을 도와드릴까요?");

      expect(result.kind).toBe("ok");
      expect(txNotificationCreate).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ userId: stranger, relatedId: 9 }) }),
      );
      expect(txNotificationCreate).toHaveBeenCalledTimes(1); // never once per manager
      expect(fanOutToOrganizationManagers).not.toHaveBeenCalled();
    });

    it("the inquirer sending a message notifies nobody (never fans out to managers)", async () => {
      const inquirerUser = { id: stranger, nickname: "문의자", isSuspended: false, suspendedUntil: null } as unknown as User;
      chatRoom.findUnique.mockResolvedValueOnce(orgRoom());
      organizationMember.findMany.mockResolvedValueOnce([{ userId: 42 }, { userId: 43 }]);
      txMessageCreate.mockResolvedValueOnce({
        id: 10,
        senderUserId: stranger,
        content: "언제 처리되나요?",
        createdAt: new Date(),
        readAt: null,
        sender: { nickname: "문의자" },
      });

      const result = await sendMessage(500, inquirerUser, "언제 처리되나요?");

      expect(result.kind).toBe("ok");
      expect(txNotificationCreate).not.toHaveBeenCalled();
      expect(fanOutToOrganizationManagers).not.toHaveBeenCalled();
    });

    it("a second manager replying to an already-answered inquiry still only notifies the inquirer once, not repeatedly to every manager", async () => {
      const secondManagerId = 43;
      const secondManager = { id: secondManagerId, nickname: "다른 담당자", isSuspended: false, suspendedUntil: null } as unknown as User;
      chatRoom.findUnique.mockResolvedValueOnce(orgRoom());
      organizationMember.findMany.mockResolvedValueOnce([{ userId: 42 }, { userId: secondManagerId }]);
      txMessageCreate.mockResolvedValueOnce({
        id: 11,
        senderUserId: secondManagerId,
        content: "추가로 확인해보겠습니다.",
        createdAt: new Date(),
        readAt: null,
        sender: { nickname: "다른 담당자" },
      });

      await sendMessage(500, secondManager, "추가로 확인해보겠습니다.");

      expect(txNotificationCreate).toHaveBeenCalledTimes(1);
      expect(txNotificationCreate).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ userId: stranger }) }),
      );
    });
  });

  // Phase N
  it("broadcasts a content-free 'message' event with the new message's bare id", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    txMessageCreate.mockResolvedValueOnce({
      id: 7,
      senderUserId: lostOwner,
      content: "안녕하세요",
      createdAt: new Date(),
      readAt: null,
      sender: { nickname: "닉네임" },
    });

    await sendMessage(100, sender, "안녕하세요");

    expect(broadcastChatEvent).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledTimes(1);
    await flushAfterCallbacks();
    expect(broadcastChatEvent).toHaveBeenCalledWith(100, { event: "message", payload: { messageId: 7 } });
  });

  it("returns the saved message even when the deferred broadcast later fails", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    txMessageCreate.mockResolvedValueOnce({
      id: 8,
      senderUserId: lostOwner,
      content: "실패해도 저장",
      createdAt: new Date(),
      readAt: null,
      sender: { nickname: "닉네임" },
    });
    broadcastChatEvent.mockRejectedValueOnce(new Error("realtime down"));

    const result = await sendMessage(100, sender, "실패해도 저장");

    // The message is saved and returned before any broadcast runs...
    expect(txMessageCreate).toHaveBeenCalledTimes(1);
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") expect(result.data.id).toBe(8);
    // ...and the broadcast failure stays inside the deferred callback.
    const [settled] = await flushAfterCallbacks();
    expect(settled.status).toBe("rejected");
    expect(broadcastChatEvent).toHaveBeenCalledWith(100, { event: "message", payload: { messageId: 8 } });
  });

  // Defensive: getOrCreateDirectChatRoom() rejects self-chat at creation
  // time, so a room whose initiator is also the post's owner shouldn't
  // exist -- if one somehow did, sendMessage must simply not notify
  // anyone rather than notifying the sender about their own message.
  it("sends no notification when the sender is the room's only participant", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(
      roomForOwners({
        initiatorUserId: lostOwner,
        directLostPost: postRef({ id: 1, userId: lostOwner, title: "지갑 분실" }),
      }),
    );
    txMessageCreate.mockResolvedValueOnce({
      id: 1,
      senderUserId: lostOwner,
      content: "안녕하세요",
      createdAt: new Date(),
      readAt: null,
      sender: { nickname: "닉네임" },
    });

    await sendMessage(100, sender, "안녕하세요");

    expect(txNotificationCreate).not.toHaveBeenCalled();
  });

  it("propagates a transaction failure instead of reporting a false success", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    $transaction.mockRejectedValueOnce(new Error("connection lost"));

    await expect(sendMessage(100, sender, "안녕하세요")).rejects.toThrow("connection lost");
  });

  // Phase 28-3: image messages -- imagePath is only ever a Storage path
  // the client already uploaded (never a trusted URL), re-validated here
  // against the chat room it's actually being sent to.
  describe("image messages", () => {
    it("rejects an imagePath that doesn't parse as a valid chat image pathname", async () => {
      chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
      parseChatImagePathname.mockReturnValueOnce(null);

      const result = await sendMessage(100, sender, "", "not-a-real-path.jpg");

      expect(result).toEqual({ kind: "invalid_image" });
      expect($transaction).not.toHaveBeenCalled();
    });

    it("rejects an imagePath that names a different chat room (never trusts the client)", async () => {
      chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
      parseChatImagePathname.mockReturnValueOnce({ chatRoomId: 999 });

      const result = await sendMessage(100, sender, "", "chat/999/y.jpg");

      expect(result).toEqual({ kind: "invalid_image" });
      expect($transaction).not.toHaveBeenCalled();
    });

    it("sends an image-only message (empty content is allowed when an image is attached)", async () => {
      chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
      parseChatImagePathname.mockReturnValueOnce({ chatRoomId: 100 });
      txMessageCreate.mockResolvedValueOnce({
        id: 1,
        senderUserId: lostOwner,
        content: "",
        imagePath: "chat/100/y.jpg",
        createdAt: new Date(),
        readAt: null,
        sender: { nickname: "닉네임" },
      });

      const result = await sendMessage(100, sender, "", "chat/100/y.jpg");

      expect(result.kind).toBe("ok");
      expect(txMessageCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            content: "",
            imagePath: "chat/100/y.jpg",
          }),
        }),
      );
      if (result.kind === "ok") {
        // Stored as the object path; returned as the access-checked endpoint.
        expect(result.data.imageUrl).toBe("/api/chat/100/messages/1/image");
      }
    });

    it("sends text + image together", async () => {
      chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
      parseChatImagePathname.mockReturnValueOnce({ chatRoomId: 100 });
      txMessageCreate.mockResolvedValueOnce({
        id: 1,
        senderUserId: lostOwner,
        content: "이거 본인 물건 맞나요?",
        imagePath: "chat/100/y.jpg",
        createdAt: new Date(),
        readAt: null,
        sender: { nickname: "닉네임" },
      });

      await sendMessage(100, sender, "이거 본인 물건 맞나요?", "chat/100/y.jpg");

      expect(txMessageCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            content: "이거 본인 물건 맞나요?",
            imagePath: "chat/100/y.jpg",
          }),
        }),
      );
    });

    it("still rejects an empty message when there's no image either", async () => {
      chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());

      const result = await sendMessage(100, sender, "   ", undefined);

      expect(result).toEqual({ kind: "invalid_content" });
      expect($transaction).not.toHaveBeenCalled();
    });
  });

  // Phase D-3
  describe("replies", () => {
    it("creates a reply and echoes back a preview of the message it replies to", async () => {
      chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
      message.findUnique.mockResolvedValueOnce({
        id: 5,
        chatRoomId: 100,
        content: "원본 메시지",
        imagePath: null,
        hiddenAt: null,
        sender: { nickname: "상대방" },
      });
      txMessageCreate.mockResolvedValueOnce({
        id: 6,
        senderUserId: lostOwner,
        content: "네 맞아요",
        imagePath: null,
        createdAt: new Date(),
        readAt: null,
        sender: { nickname: "닉네임" },
      });

      const result = await sendMessage(100, sender, "네 맞아요", undefined, 5);

      expect(result.kind).toBe("ok");
      expect(txMessageCreate).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ replyToMessageId: 5 }) }),
      );
      if (result.kind === "ok") {
        expect(result.data.replyTo).toEqual({
          id: 5,
          senderNickname: "상대방",
          content: "원본 메시지",
          hasImage: false,
        });
      }
    });

    it("rejects a replyToMessageId that doesn't exist", async () => {
      chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
      message.findUnique.mockResolvedValueOnce(null);

      const result = await sendMessage(100, sender, "네 맞아요", undefined, 999);

      expect(result).toEqual({ kind: "invalid_reply" });
      expect($transaction).not.toHaveBeenCalled();
    });

    // The core security check: a replyToMessageId is only ever trusted
    // when the target message's own (DB-read) chatRoomId matches the room
    // the new message is actually being sent to -- never whatever the
    // client implies by calling this chatRoomId's own endpoint.
    it("rejects a replyToMessageId belonging to a different chat room", async () => {
      chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
      message.findUnique.mockResolvedValueOnce({
        id: 5,
        chatRoomId: 999,
        content: "다른 방의 메시지",
        imagePath: null,
        hiddenAt: null,
        sender: { nickname: "상대방" },
      });

      const result = await sendMessage(100, sender, "네 맞아요", undefined, 5);

      expect(result).toEqual({ kind: "invalid_reply" });
      expect($transaction).not.toHaveBeenCalled();
    });

    it("allows replying to an already-hidden message, with its preview masked the same way listMessages() masks it", async () => {
      chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
      message.findUnique.mockResolvedValueOnce({
        id: 5,
        chatRoomId: 100,
        content: "실제 원본 내용",
        imagePath: "chat/100/y.jpg",
        hiddenAt: new Date(),
        // Admin-hidden, not self-deleted -- see the identical comment on
        // listMessages' own "masked preview" test above.
        hiddenByUserId: 42,
        senderUserId: foundOwner,
        sender: { nickname: "상대방" },
      });
      txMessageCreate.mockResolvedValueOnce({
        id: 6,
        senderUserId: lostOwner,
        content: "네 맞아요",
        imagePath: null,
        createdAt: new Date(),
        readAt: null,
        sender: { nickname: "닉네임" },
      });

      const result = await sendMessage(100, sender, "네 맞아요", undefined, 5);

      expect(result.kind).toBe("ok");
      if (result.kind === "ok") {
        expect(result.data.replyTo).toEqual({
          id: 5,
          senderNickname: "상대방",
          content: "[관리자에 의해 숨겨진 메시지입니다.]",
          hasImage: false,
        });
      }
    });

    it("a non-reply message has no replyTo (unchanged from before this phase)", async () => {
      chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
      txMessageCreate.mockResolvedValueOnce({
        id: 1,
        senderUserId: lostOwner,
        content: "그냥 메시지",
        createdAt: new Date(),
        readAt: null,
        sender: { nickname: "닉네임" },
      });

      const result = await sendMessage(100, sender, "그냥 메시지");

      expect(result.kind).toBe("ok");
      if (result.kind === "ok") expect(result.data.replyTo).toBeNull();
      expect(message.findUnique).not.toHaveBeenCalled();
    });
  });

  // Phase 10: a room started by a non-owner viewer (the initiator) rather
  // than by two post owners -- same funnel (participantIdsOf), so a third
  // party is rejected the same way too.
  describe("direct rooms", () => {
    const initiator = { id: stranger, nickname: "방문자", isSuspended: false, suspendedUntil: null } as unknown as User;

    it("lets the initiator send a message and notifies the post's author", async () => {
      chatRoom.findUnique.mockResolvedValueOnce(roomDirect());
      txMessageCreate.mockResolvedValueOnce({
        id: 1,
        senderUserId: stranger,
        content: "안녕하세요",
        createdAt: new Date(),
        readAt: null,
        sender: { nickname: "방문자" },
      });

      const result = await sendMessage(200, initiator, "안녕하세요");

      expect(result.kind).toBe("ok");
      expect(txNotificationCreate).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ userId: lostOwner, relatedId: 1 }) }),
      );
    });

    it("refuses to send to a participant who withdrew (회원탈퇴), writing nothing", async () => {
      chatRoom.findUnique.mockResolvedValueOnce(roomDirect());
      userTable.count.mockResolvedValueOnce(1);

      const result = await sendMessage(200, initiator, "안녕하세요");

      expect(result).toEqual({ kind: "forbidden", reason: "withdrawn" });
      expect(userTable.count).toHaveBeenCalledWith({ where: { id: { in: [lostOwner] }, withdrawnAt: { not: null } } });
      expect(txMessageCreate).not.toHaveBeenCalled();
    });

    it("lets the post's author send a message and notifies the initiator", async () => {
      chatRoom.findUnique.mockResolvedValueOnce(roomDirect());
      txMessageCreate.mockResolvedValueOnce({
        id: 2,
        senderUserId: lostOwner,
        content: "네 안녕하세요",
        createdAt: new Date(),
        readAt: null,
        sender: { nickname: "닉네임" },
      });

      await sendMessage(200, sender, "네 안녕하세요");

      expect(txNotificationCreate).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ userId: stranger, relatedId: 2 }) }),
      );
    });

    it("rejects a third party -- not the initiator, not the post's author", async () => {
      chatRoom.findUnique.mockResolvedValueOnce(roomDirect());
      const thirdParty = { id: 12345, nickname: "제3자", isSuspended: false, suspendedUntil: null } as unknown as User;

      const result = await sendMessage(200, thirdParty, "안녕하세요");

      expect(result).toEqual({ kind: "forbidden" });
      expect($transaction).not.toHaveBeenCalled();
    });
  });
});

// Phase D-4
describe("toggleMessageReaction", () => {
  it("returns not_found for a nonexistent room", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(null);

    const result = await toggleMessageReaction(999, 1, "👍", sender);

    expect(result).toEqual({ kind: "not_found" });
    expect(messageReaction.deleteMany).not.toHaveBeenCalled();
  });

  it("rejects a non-participant (A's room ID known by B)", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    const strangerUser = { ...sender, id: stranger } as unknown as User;

    const result = await toggleMessageReaction(100, 1, "👍", strangerUser);

    expect(result).toEqual({ kind: "forbidden" });
    expect(messageReaction.deleteMany).not.toHaveBeenCalled();
  });

  // Same "never trust a client-supplied id pairing" rule as sendMessage's
  // own replyToMessageId check -- a messageId that's real but belongs to
  // a different room is rejected the same way a nonexistent one is.
  it("rejects a messageId that doesn't exist", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce(null);

    const result = await toggleMessageReaction(100, 999, "👍", sender);

    expect(result).toEqual({ kind: "invalid_reaction" });
  });

  it("rejects a messageId belonging to a different chat room", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce({ chatRoomId: 999 });

    const result = await toggleMessageReaction(100, 1, "👍", sender);

    expect(result).toEqual({ kind: "invalid_reaction" });
  });

  it("adds a reaction when the requester hasn't picked this emoji yet (delete finds nothing)", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce({ chatRoomId: 100 });
    messageReaction.deleteMany.mockResolvedValueOnce({ count: 0 });
    messageReaction.findMany.mockResolvedValueOnce([{ emoji: "👍", userId: lostOwner }]);

    const result = await toggleMessageReaction(100, 1, "👍", sender);

    expect(messageReaction.create).toHaveBeenCalledWith({
      data: { messageId: 1, userId: lostOwner, emoji: "👍" },
    });
    expect(result).toEqual({
      kind: "ok",
      data: { messageId: 1, reactions: [{ emoji: "👍", count: 1, reactedByMe: true }] },
    });
  });

  // Phase N
  it("broadcasts a content-free 'reaction' event with just the message id", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce({ chatRoomId: 100 });
    messageReaction.deleteMany.mockResolvedValueOnce({ count: 0 });
    messageReaction.findMany.mockResolvedValueOnce([{ emoji: "👍", userId: lostOwner }]);

    await toggleMessageReaction(100, 1, "👍", sender);

    expect(broadcastChatEvent).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledTimes(1);
    await flushAfterCallbacks();
    expect(broadcastChatEvent).toHaveBeenCalledWith(100, { event: "reaction", payload: { messageId: 1 } });
  });

  it("removes the reaction when the requester already picked this emoji (toggle off)", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce({ chatRoomId: 100 });
    messageReaction.deleteMany.mockResolvedValueOnce({ count: 1 });
    messageReaction.findMany.mockResolvedValueOnce([]);

    const result = await toggleMessageReaction(100, 1, "👍", sender);

    expect(messageReaction.deleteMany).toHaveBeenCalledWith({
      where: { messageId: 1, userId: lostOwner, emoji: "👍" },
    });
    expect(messageReaction.create).not.toHaveBeenCalled();
    expect(result).toEqual({ kind: "ok", data: { messageId: 1, reactions: [] } });
  });

  it("lets several different participants react to the same message with different emoji", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce({ chatRoomId: 100 });
    messageReaction.deleteMany.mockResolvedValueOnce({ count: 0 });
    messageReaction.findMany.mockResolvedValueOnce([
      { emoji: "👍", userId: foundOwner },
      { emoji: "❤️", userId: lostOwner },
    ]);

    const result = await toggleMessageReaction(100, 1, "❤️", sender);

    expect(result).toEqual({
      kind: "ok",
      data: {
        messageId: 1,
        reactions: [
          { emoji: "👍", count: 1, reactedByMe: false },
          { emoji: "❤️", count: 1, reactedByMe: true },
        ],
      },
    });
  });

  it("converts a concurrent UNIQUE violation (double-click race) into a successful add", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce({ chatRoomId: 100 });
    messageReaction.deleteMany.mockResolvedValueOnce({ count: 0 });
    messageReaction.create.mockRejectedValueOnce(new FakePrismaClientKnownRequestError("P2002"));
    messageReaction.findMany.mockResolvedValueOnce([{ emoji: "👍", userId: lostOwner }]);

    const result = await toggleMessageReaction(100, 1, "👍", sender);

    expect(result.kind).toBe("ok");
  });

  it("rethrows a non-P2002 error from the INSERT", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce({ chatRoomId: 100 });
    messageReaction.deleteMany.mockResolvedValueOnce({ count: 0 });
    messageReaction.create.mockRejectedValueOnce(new Error("db down"));

    await expect(toggleMessageReaction(100, 1, "👍", sender)).rejects.toThrow("db down");
  });

  // Phase D-4 spec: reactions are metadata, not content -- a hidden
  // message can still be reacted to (no hiddenAt check anywhere in
  // toggleMessageReaction), same "hidden never blocks an action" policy
  // reply/report already follow.
  it("allows reacting to an already-hidden message (reactions are metadata, not content)", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce({ chatRoomId: 100 });
    messageReaction.deleteMany.mockResolvedValueOnce({ count: 0 });
    messageReaction.findMany.mockResolvedValueOnce([{ emoji: "👍", userId: lostOwner }]);

    const result = await toggleMessageReaction(100, 1, "👍", sender);

    expect(result.kind).toBe("ok");
  });
});

// Phase P-6: editing the sender's own message text -- strictly self-only,
// no admin override (see editMessage's own comment on why that differs
// from deleteMessage below).
describe("editMessage", () => {
  it("returns not_found for a nonexistent room", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(null);

    const result = await editMessage(999, 1, actor(lostOwner), "수정된 내용");

    expect(result).toEqual({ kind: "not_found" });
    expect(message.update).not.toHaveBeenCalled();
  });

  it("rejects a non-participant", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());

    const result = await editMessage(100, 1, actor(stranger), "수정된 내용");

    expect(result).toEqual({ kind: "forbidden" });
    expect(message.update).not.toHaveBeenCalled();
  });

  it("rejects a messageId that doesn't belong to this chat room", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce({ id: 1, chatRoomId: 999, senderUserId: lostOwner, hiddenAt: null });

    const result = await editMessage(100, 1, actor(lostOwner), "수정된 내용");

    expect(result).toEqual({ kind: "invalid_message" });
    expect(message.update).not.toHaveBeenCalled();
  });

  it("rejects editing another participant's message", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce({ id: 1, chatRoomId: 100, senderUserId: foundOwner, hiddenAt: null });

    const result = await editMessage(100, 1, actor(lostOwner), "해킹 시도");

    expect(result).toEqual({ kind: "forbidden" });
    expect(message.update).not.toHaveBeenCalled();
  });

  it("rejects editing an already-hidden/deleted message", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce({
      id: 1,
      chatRoomId: 100,
      senderUserId: lostOwner,
      hiddenAt: new Date(),
    });

    const result = await editMessage(100, 1, actor(lostOwner), "수정된 내용");

    expect(result).toEqual({ kind: "invalid_message" });
    expect(message.update).not.toHaveBeenCalled();
  });

  it("rejects an empty (whitespace-only) edit", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce({ id: 1, chatRoomId: 100, senderUserId: lostOwner, hiddenAt: null });

    const result = await editMessage(100, 1, actor(lostOwner), "   ");

    expect(result).toEqual({ kind: "invalid_content" });
    expect(message.update).not.toHaveBeenCalled();
  });

  it("edits the sender's own message, stamps editedAt, and broadcasts a 'message' realtime event", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce({ id: 1, chatRoomId: 100, senderUserId: lostOwner, hiddenAt: null });
    const editedAt = new Date();
    message.update.mockResolvedValueOnce({
      id: 1,
      senderUserId: lostOwner,
      content: "수정된 내용",
      imagePath: null,
      createdAt: new Date("2026-01-01"),
      editedAt,
      sender: { nickname: "닉네임" },
      replyToMessage: null,
    });
    messageReaction.findMany.mockResolvedValueOnce([]);

    const result = await editMessage(100, 1, actor(lostOwner), "  수정된 내용  ");

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.data.content).toBe("수정된 내용");
      expect(result.data.editedAt).toBe(editedAt);
    }
    expect(message.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 1 },
        data: { content: "수정된 내용", editedAt: expect.any(Date) },
      }),
    );
    // Reuses the exact same "message" event sendMessage's own broadcast
    // uses -- ChatThread.tsx's syncLatest() already re-fetches-and-
    // upserts-by-id on it, so an edit needs no new realtime event type.
    expect(broadcastChatEvent).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledTimes(1);
    await flushAfterCallbacks();
    expect(broadcastChatEvent).toHaveBeenCalledWith(100, { event: "message", payload: { messageId: 1 } });
  });
});

// Phase P-6: soft-deleting ("삭제") a message reuses the existing
// hiddenAt/hiddenByUserId columns (admin moderation's own "hide" fields) --
// see deleteMessage's own comment for why this isn't a new column/policy.
describe("deleteMessage", () => {
  it("returns not_found for a nonexistent room", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(null);

    const result = await deleteMessage(999, 1, sender);

    expect(result).toEqual({ kind: "not_found" });
    expect(message.update).not.toHaveBeenCalled();
  });

  it("rejects a non-participant", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());

    const result = await deleteMessage(100, 1, { ...sender, id: stranger } as unknown as User);

    expect(result).toEqual({ kind: "forbidden" });
    expect(message.update).not.toHaveBeenCalled();
  });

  it("rejects a messageId that doesn't belong to this chat room", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce({ chatRoomId: 999, senderUserId: lostOwner, hiddenAt: null });

    const result = await deleteMessage(100, 1, sender);

    expect(result).toEqual({ kind: "invalid_message" });
    expect(message.update).not.toHaveBeenCalled();
  });

  it("rejects deleting another participant's message when the requester isn't an admin", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce({ chatRoomId: 100, senderUserId: foundOwner, hiddenAt: null });

    const result = await deleteMessage(100, 1, { ...sender, isAdmin: false } as unknown as User);

    expect(result).toEqual({ kind: "forbidden" });
    expect(message.update).not.toHaveBeenCalled();
  });

  it("deletes the sender's own message and broadcasts a 'message' realtime event", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce({ chatRoomId: 100, senderUserId: lostOwner, hiddenAt: null });
    message.update.mockResolvedValueOnce({});

    const result = await deleteMessage(100, 1, sender);

    expect(result).toEqual({ kind: "ok", data: { messageId: 1 } });
    expect(message.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { hiddenAt: expect.any(Date), hiddenByUserId: lostOwner, hiddenReason: null },
    });
    expect(broadcastChatEvent).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledTimes(1);
    await flushAfterCallbacks();
    expect(broadcastChatEvent).toHaveBeenCalledWith(100, { event: "message", payload: { messageId: 1 } });
  });

  // Phase P-6: mirrors posts/service.ts's deleteLostPost/deleteFoundPost's
  // own asAdmin bypass -- an existing admin capability pattern, not a new
  // one, and separate from (doesn't change) the report -> HIDE_MESSAGE flow.
  // Legal pre-beta Phase: no admin bypass here any more -- an admin hides
  // someone else's message only through a MESSAGE report
  // (moderation/service.ts::applyReportAction).
  it("refuses an admin who isn't in the room, without reading or writing the message", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());

    const admin = { ...sender, id: 77, isAdmin: true } as unknown as User;
    const result = await deleteMessage(100, 1, admin);

    expect(result).toEqual({ kind: "forbidden" });
    expect(message.findUnique).not.toHaveBeenCalled();
    expect(message.update).not.toHaveBeenCalled();
  });

  it("refuses an admin participant deleting the other participant's message", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce({ chatRoomId: 100, senderUserId: foundOwner, hiddenAt: null });

    const adminParticipant = { ...sender, isAdmin: true } as unknown as User; // lostOwner, a participant
    const result = await deleteMessage(100, 1, adminParticipant);

    expect(result).toEqual({ kind: "forbidden" });
    expect(message.update).not.toHaveBeenCalled();
  });

  it("is idempotent -- deleting an already-hidden message succeeds without writing again or re-broadcasting", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce({ chatRoomId: 100, senderUserId: lostOwner, hiddenAt: new Date() });

    const result = await deleteMessage(100, 1, sender);

    expect(result).toEqual({ kind: "ok", data: { messageId: 1 } });
    expect(message.update).not.toHaveBeenCalled();
    expect(broadcastChatEvent).not.toHaveBeenCalled();
    expect(after).not.toHaveBeenCalled();
  });

  // Phase 10B: self-delete purges the actual Storage object, not just the
  // display -- see Phase 10A's retention policy (a self-deleted photo has
  // no remaining reason to stay in Storage, unlike an admin-hidden one).
  describe("self-delete image cleanup (Phase 10B)", () => {
    it("deletes the Storage object and nulls imagePath when the sender deletes their own message with an image", async () => {
      chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
      message.findUnique.mockResolvedValueOnce({
        chatRoomId: 100,
        senderUserId: lostOwner,
        hiddenAt: null,
        imagePath: "chat/100/photo.jpg",
      });
      message.update.mockResolvedValueOnce({});

      const result = await deleteMessage(100, 1, sender);

      expect(result).toEqual({ kind: "ok", data: { messageId: 1 } });
      expect(message.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: {
          hiddenAt: expect.any(Date),
          hiddenByUserId: lostOwner,
          hiddenReason: null,
          imagePath: null,
        },
      });
      // Storage cleanup runs after the response (after()), never inline.
      expect(deleteChatImageSafely).not.toHaveBeenCalled();
      await flushAfterCallbacks();
      expect(deleteChatImageSafely).toHaveBeenCalledWith("chat/100/photo.jpg");
    });

    it("does not touch Storage for a self-deleted message with no image", async () => {
      chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
      message.findUnique.mockResolvedValueOnce({
        chatRoomId: 100,
        senderUserId: lostOwner,
        hiddenAt: null,
        imagePath: null,
      });
      message.update.mockResolvedValueOnce({});

      await deleteMessage(100, 1, sender);

      await flushAfterCallbacks();
      expect(deleteChatImageSafely).not.toHaveBeenCalled();
      expect(message.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: { hiddenAt: expect.any(Date), hiddenByUserId: lostOwner, hiddenReason: null },
      });
    });

    // The admin-bypass path in this same function is still an admin
    // acting on someone else's message (hiddenByUserId !== senderUserId),
    // exactly like the separate moderation/service.ts HIDE_MESSAGE flow --
    // both preserve the image as potential evidence, per Phase 10A.
    it("never touches another sender's image (that path is refused outright)", async () => {
      chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
      message.findUnique.mockResolvedValueOnce({
        chatRoomId: 100,
        senderUserId: foundOwner,
        hiddenAt: null,
        imagePath: "chat/100/photo.jpg",
      });

      const result = await deleteMessage(100, 1, { ...sender, isAdmin: true } as unknown as User);

      expect(result).toEqual({ kind: "forbidden" });
      await flushAfterCallbacks();
      expect(deleteChatImageSafely).not.toHaveBeenCalled();
    });
  });
});

// Phase 11: notification deep-linking reads a message's chatRoomId
// through this -- deliberately returns nothing but id/chatRoomId (no
// content, no sender) since it performs no authorization of its own;
// callers re-derive real access via getChatRoomForUser().
describe("getMessage", () => {
  it("returns the message's id and chatRoomId", async () => {
    message.findUnique.mockResolvedValueOnce({ id: 42, chatRoomId: 100 });

    const result = await getMessage(42);

    expect(result).toEqual({ id: 42, chatRoomId: 100 });
    expect(message.findUnique).toHaveBeenCalledWith({
      where: { id: 42 },
      select: { id: true, chatRoomId: true },
    });
  });

  it("returns null for a nonexistent message", async () => {
    message.findUnique.mockResolvedValueOnce(null);
    expect(await getMessage(999)).toBeNull();
  });
});

// A post deleted after a chat started from it: the room's post FK is now
// NULL (ON DELETE SET NULL) and only its type/title snapshot remains. The
// chat itself must keep working for both participants.
describe("rooms whose post was deleted", () => {
  const deletedPostRoom = () =>
    roomDirect({ directLostPost: null, directFoundPost: null, postType: "lost", postTitle: "검은 지갑" });

  it("still opens for a participant, showing the snapshot title with no post id or image", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(deletedPostRoom());
    userTable.findUnique.mockResolvedValueOnce({ id: lostOwner, nickname: "분실자", publicId: "p" });

    const result = await getChatRoomForUser(200, stranger);

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.data.post).toEqual({ id: null, title: "검은 지갑", type: "lost", imageUrl: null, deleted: true, completed: false });
      expect(result.data.counterpart).toMatchObject({ kind: "user", id: lostOwner });
    }
  });

  it("is still forbidden to a non-participant", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(deletedPostRoom());

    expect(await getChatRoomForUser(200, foundOwner)).toEqual({ kind: "forbidden" });
  });

  it("keeps its messages readable", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(deletedPostRoom());
    message.findMany.mockResolvedValueOnce([
      {
        id: 1,
        chatRoomId: 200,
        senderUserId: lostOwner,
        content: "아직 가지고 계신가요?",
        imagePath: null,
        createdAt: new Date(),
        editedAt: null,
        hiddenAt: null,
        hiddenByUserId: null,
        replyToMessage: null,
        sender: { nickname: "분실자" },
      },
    ]);
    messageReaction.findMany.mockResolvedValueOnce([]);
    chatRead.findUnique.mockResolvedValueOnce(null);

    const result = await listMessages(200, stranger);

    expect(result.kind).toBe("ok");
    if (result.kind === "ok") expect(result.data.items.map((m) => m.content)).toEqual(["아직 가지고 계신가요?"]);
  });

  it("stays in the chat list, marked as a deleted post", async () => {
    chatRoom.findMany.mockResolvedValueOnce([
      { ...deletedPostRoom(), messages: [{ content: "네", createdAt: new Date(), hiddenAt: null }] },
    ]);
    userTable.findUnique.mockResolvedValue({ id: lostOwner, nickname: "분실자", publicId: "p" });

    const rooms = await listChatRoomsForUser(stranger);

    expect(rooms).toHaveLength(1);
    expect(rooms[0].post).toMatchObject({ id: null, title: "검은 지갑", deleted: true });
  });

  it("opens for an admin reviewing a report, without a link target", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(deletedPostRoom());
    userTable.findUnique.mockResolvedValue({ id: lostOwner, nickname: "분실자", publicId: "p" });
    message.findMany.mockResolvedValueOnce([]);

    const room = await openAsAdmin(200);

    expect(room?.post).toEqual({ id: null, type: "lost", title: "검은 지갑", deleted: true });
  });
});

// Chat image Phase: who may fetch a chat image (GET .../image), and what
// sendMessage accepts as an image. Images live in the private chat-images
// bucket; Message.imagePath holds the object path.
describe("getChatImageForViewer", () => {
  const user = (id: number, isAdmin = false) => ({ id, isAdmin }) as unknown as User;
  const imageMessage = (overrides: Partial<Record<string, unknown>> = {}) => ({
    chatRoomId: 100,
    imagePath: "chat/100/a.webp",
    hiddenAt: null,
    ...overrides,
  });

  beforeEach(() => {
    parseChatImagePathname.mockImplementation((path: string) => {
      const m = /^chat\/(\d+)\//.exec(path);
      return m ? { chatRoomId: Number(m[1]) } : null;
    });
  });

  it("lets both participants of the room see the image", async () => {
    for (const viewer of [lostOwner, foundOwner]) {
      chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
      message.findUnique.mockResolvedValueOnce(imageMessage());

      expect(await getChatImageForViewer(100, 7, user(viewer))).toEqual({ kind: "ok", path: "chat/100/a.webp" });
    }
  });

  it("forbids a signed-in user who isn't a participant, without even reading the message", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());

    expect(await getChatImageForViewer(100, 7, user(stranger))).toEqual({ kind: "forbidden" });
    expect(message.findUnique).not.toHaveBeenCalled();
  });

  it("can't be bypassed by pairing my own room's id with another room's message id", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners()); // room 100: viewer is a participant
    message.findUnique.mockResolvedValueOnce(imageMessage({ chatRoomId: 555, imagePath: "chat/555/b.webp" }));

    expect(await getChatImageForViewer(100, 7, user(lostOwner))).toEqual({ kind: "not_found" });
  });

  it("refuses a stored path that names a different room", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce(imageMessage({ imagePath: "chat/555/b.webp" }));

    expect(await getChatImageForViewer(100, 7, user(lostOwner))).toEqual({ kind: "not_found" });
  });

  it("serves nothing for a hidden/deleted message or one without an image", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce(imageMessage({ hiddenAt: new Date() }));
    expect(await getChatImageForViewer(100, 7, user(lostOwner))).toEqual({ kind: "not_found" });

    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce(imageMessage({ imagePath: null }));
    expect(await getChatImageForViewer(100, 7, user(lostOwner))).toEqual({ kind: "not_found" });

    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    message.findUnique.mockResolvedValueOnce(null);
    expect(await getChatImageForViewer(100, 7, user(lostOwner))).toEqual({ kind: "not_found" });
  });

  it("returns not_found for a room that doesn't exist", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(null);
    expect(await getChatImageForViewer(404, 7, user(lostOwner))).toEqual({ kind: "not_found" });
  });

  it("lets a non-participant admin through only with a message report for this room, and logs it", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    reportTable.findUnique.mockResolvedValueOnce({ targetType: "MESSAGE", targetId: 4242 });
    message.findUnique.mockResolvedValueOnce({ chatRoomId: 100 }).mockResolvedValueOnce(imageMessage());

    expect(await getChatImageForViewer(100, 7, user(stranger, true), 5)).toEqual({ kind: "ok", path: "chat/100/a.webp" });
    expect(adminAccessLog.create).toHaveBeenCalledWith({
      data: { adminUserId: stranger, resource: "chat_image", chatRoomId: 100, messageId: 7, reportId: 5 },
    });
  });

  it("refuses a suspended admin who passes a report id, without reading the report or the message (H-1)", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    const suspendedAdmin = { id: stranger, isAdmin: true, isSuspended: true, suspendedUntil: null } as unknown as User;

    expect(await getChatImageForViewer(100, 7, suspendedAdmin, 5)).toEqual({ kind: "forbidden" });
    expect(reportTable.findUnique).not.toHaveBeenCalled();
    expect(message.findUnique).not.toHaveBeenCalled();
    expect(adminAccessLog.create).not.toHaveBeenCalled();
  });

  it("refuses a non-participant admin without a report, or with another room's report", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    expect(await getChatImageForViewer(100, 7, user(stranger, true))).toEqual({ kind: "forbidden" });

    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    reportTable.findUnique.mockResolvedValueOnce({ targetType: "MESSAGE", targetId: 4242 });
    message.findUnique.mockResolvedValueOnce({ chatRoomId: 555 });
    expect(await getChatImageForViewer(100, 7, user(stranger, true), 5)).toEqual({ kind: "forbidden" });
    expect(adminAccessLog.create).not.toHaveBeenCalled();
  });

  it("organization inquiry room: the inquirer and current managers may see it, a plain member may not", async () => {
    const room = () => orgRoom({ id: 100 });
    // manager
    chatRoom.findUnique.mockResolvedValueOnce(room());
    organizationMember.findMany.mockResolvedValueOnce([{ userId: 31 }]);
    message.findUnique.mockResolvedValueOnce(imageMessage());
    expect((await getChatImageForViewer(100, 7, user(31))).kind).toBe("ok");
    // inquirer
    chatRoom.findUnique.mockResolvedValueOnce(room());
    organizationMember.findMany.mockResolvedValueOnce([{ userId: 31 }]);
    message.findUnique.mockResolvedValueOnce(imageMessage());
    expect((await getChatImageForViewer(100, 7, user(stranger))).kind).toBe("ok");
    // anyone else (e.g. a plain MEMBER, who isn't in the LEADER/ADMIN list)
    chatRoom.findUnique.mockResolvedValueOnce(room());
    organizationMember.findMany.mockResolvedValueOnce([{ userId: 31 }]);
    expect((await getChatImageForViewer(100, 7, user(32))).kind).toBe("forbidden");
  });
});

describe("sendMessage image validation (private bucket)", () => {
  beforeEach(() => {
    parseChatImagePathname.mockReturnValue({ chatRoomId: 100 });
  });

  it("rejects an image path whose object was never uploaded", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    chatImageExists.mockResolvedValueOnce(false);

    expect(await sendMessage(100, sender, "", "chat/100/never-uploaded.webp")).toEqual({ kind: "invalid_image" });
    expect($transaction).not.toHaveBeenCalled();
  });

  it("rejects an object that already backs another message (unique imagePath)", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    $transaction.mockRejectedValueOnce(new FakePrismaClientKnownRequestError("P2002"));

    expect(await sendMessage(100, sender, "", "chat/100/used.webp")).toEqual({ kind: "invalid_image" });
  });

  it("stores the object path itself, never a URL", async () => {
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    txMessageCreate.mockResolvedValueOnce({
      id: 9,
      chatRoomId: 100,
      senderUserId: lostOwner,
      content: "",
      imagePath: "chat/100/x.webp",
      hiddenAt: null,
      createdAt: new Date(),
      sender: { nickname: "닉네임" },
    });

    const result = await sendMessage(100, sender, "", "chat/100/x.webp");

    expect(txMessageCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ imagePath: "chat/100/x.webp" }) }),
    );
    expect(result.kind === "ok" && result.data.imageUrl).toBe("/api/chat/100/messages/9/image");
  });
});

describe("sendMessage server-side image check (Legal pre-beta Phase)", () => {
  it("refuses an uploaded object that isn't a real image and removes it", async () => {
    parseChatImagePathname.mockReturnValue({ chatRoomId: 100 });
    chatRoom.findUnique.mockResolvedValueOnce(roomForOwners());
    sanitizeStoredImage.mockResolvedValueOnce({ ok: false, reason: "not_image" });

    expect(await sendMessage(100, sender, "", "chat/100/fake.webp")).toEqual({ kind: "invalid_image" });
    expect(sanitizeStoredImage).toHaveBeenCalledWith("chat-images", "chat/100/fake.webp", { cacheControl: "60" });
    expect(deleteChatImageSafely).toHaveBeenCalledWith("chat/100/fake.webp");
    expect($transaction).not.toHaveBeenCalled();
  });
});

describe("release C (M-1): suspended senders can't edit or delete messages", () => {
  const suspended = { id: 1, isSuspended: true, suspendedUntil: null, isAdmin: false } as unknown as User;
  it("refuses editMessage and deleteMessage before reading the room or message", async () => {
    expect(await editMessage(1, 5, suspended, "x")).toEqual({ kind: "forbidden", reason: "suspended" });
    expect(await deleteMessage(1, 5, suspended)).toEqual({ kind: "forbidden", reason: "suspended" });
    expect(chatRoom.findUnique).not.toHaveBeenCalled();
    expect(message.findUnique).not.toHaveBeenCalled();
    expect(message.update).not.toHaveBeenCalled();
  });
});
