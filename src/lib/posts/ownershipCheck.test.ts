import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  foundPost: { findUnique: vi.fn() },
  ownershipCheck: { findUnique: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: db }));

import { ownershipCheckFor, parseOwnershipInput, saveOwnershipCheck } from "./ownershipCheck";

beforeEach(() => {
  vi.clearAllMocks();
  db.foundPost.findUnique.mockResolvedValue({ userId: 7, removedAt: null });
});

describe("N-1 parseOwnershipInput", () => {
  it("accepts a fixed question with an optional item memo", () => {
    expect(parseOwnershipInput({ question: "inside", note: "  파란 볼펜  두 자루 " })).toEqual({ ok: true, value: { question: "inside", note: "파란 볼펜 두 자루" } });
    expect(parseOwnershipInput({ question: "mark", note: "" })).toEqual({ ok: true, value: { question: "mark", note: null } });
  });

  it("rejects unknown questions, long memos and memos that look like personal data", () => {
    expect(parseOwnershipInput({ question: "name" })).toEqual({ ok: false, error: "invalid_question" });
    expect(parseOwnershipInput({ question: "inside", note: "가".repeat(101) })).toEqual({ ok: false, error: "note_too_long" });
    expect(parseOwnershipInput({ question: "inside", note: "학생증 번호 60231234" })).toEqual({ ok: false, error: "note_personal" });
  });
});

describe("N-1 saveOwnershipCheck", () => {
  it("lets only the author set, change and remove it", async () => {
    expect(await saveOwnershipCheck(8, 1, { question: "inside", note: "볼펜" })).toBe("forbidden");
    expect(db.ownershipCheck.upsert).not.toHaveBeenCalled();
    expect(await saveOwnershipCheck(7, 1, { question: "inside", note: "볼펜" })).toBe("ok");
    expect(db.ownershipCheck.upsert).toHaveBeenCalledWith(expect.objectContaining({ create: { foundPostId: 1, question: "inside", note: "볼펜" } }));
    expect(await saveOwnershipCheck(7, 1, null)).toBe("ok");
    expect(db.ownershipCheck.deleteMany).toHaveBeenCalledWith({ where: { foundPostId: 1 } });
  });

  it("refuses removed or missing posts and invalid input without writing", async () => {
    db.foundPost.findUnique.mockResolvedValueOnce({ userId: 7, removedAt: new Date() });
    expect(await saveOwnershipCheck(7, 1, { question: "inside" })).toBe("not_found");
    db.foundPost.findUnique.mockResolvedValueOnce(null);
    expect(await saveOwnershipCheck(7, 1, { question: "inside" })).toBe("not_found");
    expect(await saveOwnershipCheck(7, 1, { question: "phone" })).toBe("invalid_question");
    expect(db.ownershipCheck.upsert).not.toHaveBeenCalled();
  });
});

describe("N-1 ownershipCheckFor", () => {
  it("shows the memo to the author only", async () => {
    db.ownershipCheck.findUnique.mockResolvedValue({ question: "damage", note: "모서리 깨짐" });
    expect(await ownershipCheckFor(1, { isAuthor: true })).toEqual({ question: "damage", note: "모서리 깨짐" });
    expect(await ownershipCheckFor(1, { isAuthor: false })).toEqual({ question: "damage", note: null });
    db.ownershipCheck.findUnique.mockResolvedValue(null);
    expect(await ownershipCheckFor(1, { isAuthor: false })).toBeNull();
  });
});
