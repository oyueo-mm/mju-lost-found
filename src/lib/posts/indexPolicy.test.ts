import { describe, expect, it } from "vitest";
import { INDEXABLE_MAX_AGE_DAYS, isPostIndexable } from "./indexPolicy";

const now = new Date("2026-12-16T00:00:00Z");
const day = 24 * 60 * 60 * 1000;
const base = { status: "보관 중", createdAt: new Date(now.getTime() - 3 * day), imageUrl: null };

describe("isPostIndexable", () => {
  it("allows a recent open post without photos", () => {
    expect(isPostIndexable(base, now)).toBe(true);
    expect(isPostIndexable({ ...base, status: "찾는 중" }, now)).toBe(true);
  });

  it("blocks closed posts", () => {
    for (const status of ["찾음", "완료", "FOUND", "COMPLETED"]) {
      expect(isPostIndexable({ ...base, status }, now)).toBe(false);
    }
  });

  it("blocks posts older than the age limit", () => {
    expect(isPostIndexable({ ...base, createdAt: new Date(now.getTime() - INDEXABLE_MAX_AGE_DAYS * day) }, now)).toBe(true);
    expect(isPostIndexable({ ...base, createdAt: new Date(now.getTime() - (INDEXABLE_MAX_AGE_DAYS + 1) * day) }, now)).toBe(false);
  });

  it("blocks posts with photos", () => {
    expect(isPostIndexable({ ...base, imageUrl: "/x.jpg" }, now)).toBe(false);
    expect(isPostIndexable({ ...base, images: [{}] }, now)).toBe(false);
  });
});
