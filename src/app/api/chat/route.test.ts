import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { jsonError } from "@/lib/posts/response";

const requireUserForApi = vi.fn();
// 실명·학과 gate: passes (null) unless a test says otherwise.
const requireIdentityForApi = vi.fn();
const getOrCreateDirectChatRoom = vi.fn();
const listChatRoomsForUser = vi.fn();

vi.mock("@/lib/chat/http", async () => {
  const response = await import("@/lib/posts/response");
  const chatResponse = await import("@/lib/chat/response");
  return { ...response, ...chatResponse, requireUserForApi, requireIdentityForApi };
});
vi.mock("@/lib/chat/service", () => ({ getOrCreateDirectChatRoom, listChatRoomsForUser }));

const { GET, POST } = await import("./route");

const sessionUser = { id: 1, nickname: "닉네임" };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/chat", () => {
  it("rejects an unauthenticated request", async () => {
    requireUserForApi.mockResolvedValueOnce({ response: jsonError(401, "로그인이 필요합니다.") });

    const res = await GET();

    expect(res.status).toBe(401);
    expect(listChatRoomsForUser).not.toHaveBeenCalled();
  });

  it("returns the current user's chat rooms", async () => {
    requireUserForApi.mockResolvedValueOnce({ user: sessionUser });
    listChatRoomsForUser.mockResolvedValueOnce([{ id: 1 }]);

    const res = await GET();
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.data).toEqual([{ id: 1 }]);
    expect(listChatRoomsForUser).toHaveBeenCalledWith(1);
  });
});

describe("POST /api/chat", () => {
  it("rejects an invalid body", async () => {
    requireUserForApi.mockResolvedValueOnce({ user: sessionUser });

    const res = await POST(
      new NextRequest("http://localhost/api/chat", { method: "POST", body: JSON.stringify({}) }),
    );

    expect(res.status).toBe(400);
    expect(getOrCreateDirectChatRoom).not.toHaveBeenCalled();
  });

  // Phase J-2: { matchId } was the other accepted body shape until the
  // Match domain was removed; it's now just an invalid body like any other.
  it("rejects a { matchId } body now that Match is gone", async () => {
    requireUserForApi.mockResolvedValueOnce({ user: sessionUser });

    const res = await POST(
      new NextRequest("http://localhost/api/chat", { method: "POST", body: JSON.stringify({ matchId: 1 }) }),
    );

    expect(res.status).toBe(400);
    expect(getOrCreateDirectChatRoom).not.toHaveBeenCalled();
  });

  // Phase 10: the { postType, postId } body shape creates/returns the
  // direct room with that post's author.
  describe("direct chat body ({ postType, postId })", () => {
    it("rejects an unauthenticated request", async () => {
      requireUserForApi.mockResolvedValueOnce({ response: jsonError(401, "로그인이 필요합니다.") });

      const res = await POST(
        new NextRequest("http://localhost/api/chat", {
          method: "POST",
          body: JSON.stringify({ postType: "lost", postId: 1 }),
        }),
      );

      expect(res.status).toBe(401);
      expect(getOrCreateDirectChatRoom).not.toHaveBeenCalled();
    });

    it("creates/returns the direct chat room for a valid post", async () => {
      requireUserForApi.mockResolvedValueOnce({ user: sessionUser });
      getOrCreateDirectChatRoom.mockResolvedValueOnce({ kind: "ok", data: { id: 200, roomType: "direct" } });

      const res = await POST(
        new NextRequest("http://localhost/api/chat", {
          method: "POST",
          body: JSON.stringify({ postType: "lost", postId: 1 }),
        }),
      );
      const json = await res.json();

      expect(res.status).toBe(201);
      expect(json.data.id).toBe(200);
      expect(getOrCreateDirectChatRoom).toHaveBeenCalledWith("lost", 1, sessionUser, undefined, false);
    });

    // 단계 5 N-7: a room opened from an AI recommendation card is marked once
    // at creation; anything but a literal true is rejected or treated as false.
    it("passes viaRecommendation only when the body says exactly true", async () => {
      requireUserForApi.mockResolvedValueOnce({ user: sessionUser });
      getOrCreateDirectChatRoom.mockResolvedValueOnce({ kind: "ok", data: { id: 202, roomType: "direct" } });

      const res = await POST(
        new NextRequest("http://localhost/api/chat", {
          method: "POST",
          body: JSON.stringify({ postType: "found", postId: 3, viaRecommendation: true }),
        }),
      );

      expect(res.status).toBe(201);
      expect(getOrCreateDirectChatRoom).toHaveBeenCalledWith("found", 3, sessionUser, undefined, true);

      requireUserForApi.mockResolvedValueOnce({ user: sessionUser });
      const bad = await POST(
        new NextRequest("http://localhost/api/chat", {
          method: "POST",
          body: JSON.stringify({ postType: "found", postId: 3, viaRecommendation: "yes" }),
        }),
      );
      expect(bad.status).toBe(400);
    });

    // Phase 12-9 §3/§4: commentId passes through so the room's counterpart
    // can be that comment's own author instead of the post's author.
    it("passes commentId through when chatting with a comment's author", async () => {
      requireUserForApi.mockResolvedValueOnce({ user: sessionUser });
      getOrCreateDirectChatRoom.mockResolvedValueOnce({ kind: "ok", data: { id: 201, roomType: "direct" } });

      const res = await POST(
        new NextRequest("http://localhost/api/chat", {
          method: "POST",
          body: JSON.stringify({ postType: "lost", postId: 1, commentId: 55 }),
        }),
      );

      expect(res.status).toBe(201);
      expect(getOrCreateDirectChatRoom).toHaveBeenCalledWith("lost", 1, sessionUser, 55, false);
    });

    it("returns 404 for a nonexistent/deleted post", async () => {
      requireUserForApi.mockResolvedValueOnce({ user: sessionUser });
      getOrCreateDirectChatRoom.mockResolvedValueOnce({ kind: "not_found" });

      const res = await POST(
        new NextRequest("http://localhost/api/chat", {
          method: "POST",
          body: JSON.stringify({ postType: "lost", postId: 999 }),
        }),
      );

      expect(res.status).toBe(404);
    });

    it("returns 403 for the post's own author (self-chat)", async () => {
      requireUserForApi.mockResolvedValueOnce({ user: sessionUser });
      getOrCreateDirectChatRoom.mockResolvedValueOnce({ kind: "forbidden", reason: "self" });

      const res = await POST(
        new NextRequest("http://localhost/api/chat", {
          method: "POST",
          body: JSON.stringify({ postType: "lost", postId: 1 }),
        }),
      );
      const json = await res.json();

      expect(res.status).toBe(403);
      expect(json.error).toBe("자기 자신의 게시물에는 채팅을 시작할 수 없습니다.");
    });

    it("returns 403 for a suspended requester", async () => {
      requireUserForApi.mockResolvedValueOnce({ user: sessionUser });
      getOrCreateDirectChatRoom.mockResolvedValueOnce({ kind: "forbidden", reason: "suspended" });

      const res = await POST(
        new NextRequest("http://localhost/api/chat", {
          method: "POST",
          body: JSON.stringify({ postType: "lost", postId: 1 }),
        }),
      );
      const json = await res.json();

      expect(res.status).toBe(403);
      expect(json.error).toBe("정지된 계정은 이 기능을 사용할 수 없습니다.");
    });

    it("rejects a body missing postId", async () => {
      requireUserForApi.mockResolvedValueOnce({ user: sessionUser });

      const res = await POST(
        new NextRequest("http://localhost/api/chat", { method: "POST", body: JSON.stringify({ postType: "lost" }) }),
      );

      expect(res.status).toBe(400);
      expect(getOrCreateDirectChatRoom).not.toHaveBeenCalled();
    });
  });
});

describe("실명·학과 gate", () => {
  it("refuses with 403 identity_required before doing anything when 실명·학과 is missing", async () => {
    requireUserForApi.mockResolvedValueOnce({ user: sessionUser });
    requireIdentityForApi.mockResolvedValueOnce(NextResponse.json({ error: "실명·학과 정보를 먼저 등록해주세요.", code: "identity_required" }, { status: 403 }));

    const res = await POST(
        new NextRequest("http://localhost/api/chat", { method: "POST", body: JSON.stringify({ postType: "lost", postId: 1 }) }),
      );

    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("identity_required");
    expect(requireIdentityForApi).toHaveBeenCalledWith(sessionUser);
    expect(getOrCreateDirectChatRoom).not.toHaveBeenCalled();
  });
});
