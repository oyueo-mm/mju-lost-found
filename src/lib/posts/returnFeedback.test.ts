import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ postReturn: { findUnique: vi.fn(), updateMany: vi.fn() } }));
vi.mock("@/lib/db/prisma", () => ({ prisma: db }));

import { confirmReturn, feedbackView, rateReturn } from "./returnFeedback";

// owner 1, finder 2; the owner pressed 찾음 완료
const row = (over: Record<string, unknown> = {}) => ({
  id: 5,
  completedByUserId: 1,
  ownerUserId: 1,
  finderUserId: 2,
  confirmedAt: null,
  ownerRating: null,
  finderRating: null,
  revokedAt: null,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.postReturn.findUnique.mockResolvedValue(row());
});

describe("R-5·N-7 feedbackView", () => {
  it("shows each side its own role, rating and whether it may confirm", () => {
    expect(feedbackView(row({ finderRating: "good" }), 2)).toEqual({ returnId: 5, role: "finder", canConfirm: true, confirmed: false, completedByMe: false, myRating: "good" });
    expect(feedbackView(row({ finderRating: "good" }), 1)).toEqual({ returnId: 5, role: "owner", canConfirm: false, confirmed: false, completedByMe: true, myRating: null });
  });

  it("shows nothing to outsiders or for a revoked return, and ignores unknown stored ratings", () => {
    expect(feedbackView(row(), 3)).toBeNull();
    expect(feedbackView(row({ revokedAt: new Date() }), 2)).toBeNull();
    expect(feedbackView(row({ ownerRating: "great" }), 1)?.myRating).toBeNull();
  });
});

describe("R-5 confirmReturn", () => {
  it("lets only the partner (not the one who completed) confirm, once", async () => {
    expect(await confirmReturn(1, 5)).toBe("not_allowed");
    expect(await confirmReturn(3, 5)).toBe("not_found");
    expect(db.postReturn.updateMany).not.toHaveBeenCalled();
    expect(await confirmReturn(2, 5)).toBe("ok");
    expect(db.postReturn.updateMany).toHaveBeenCalledWith({
      where: { id: 5, revokedAt: null, confirmedAt: null, completedByUserId: { not: 2 } },
      data: { confirmedAt: expect.any(Date) },
    });
  });

  it("treats an already confirmed return as done without writing again", async () => {
    db.postReturn.findUnique.mockResolvedValue(row({ confirmedAt: new Date() }));
    expect(await confirmReturn(2, 5)).toBe("ok");
    expect(db.postReturn.updateMany).not.toHaveBeenCalled();
  });
});

describe("N-7 rateReturn", () => {
  it("stores a rating only with the separate consent, on the viewer's own side, with the consent time", async () => {
    expect(await rateReturn(1, 5, "okay")).toBe("consent_required");
    expect(await rateReturn(1, 5, "okay", "yes")).toBe("consent_required");
    expect(db.postReturn.updateMany).not.toHaveBeenCalled();
    expect(await rateReturn(1, 5, "okay", true)).toBe("ok");
    expect(db.postReturn.updateMany).toHaveBeenLastCalledWith({ where: { id: 5, revokedAt: null, ownerUserId: 1 }, data: { ownerRating: "okay", ownerRatingConsentAt: expect.any(Date) } });
  });

  it("clearing a rating withdraws its consent too (no consent needed to clear)", async () => {
    expect(await rateReturn(2, 5, null)).toBe("ok");
    expect(db.postReturn.updateMany).toHaveBeenLastCalledWith({ where: { id: 5, revokedAt: null, finderUserId: 2 }, data: { finderRating: null, finderRatingConsentAt: null } });
  });

  it("refuses free text, outsiders and missing returns", async () => {
    expect(await rateReturn(1, 5, "정말 좋았어요", true)).toBe("not_allowed");
    expect(await rateReturn(3, 5, "good", true)).toBe("not_found");
    db.postReturn.findUnique.mockResolvedValueOnce(null);
    expect(await rateReturn(1, 6, "good", true)).toBe("not_found");
    expect(db.postReturn.updateMany).not.toHaveBeenCalled();
  });
});
