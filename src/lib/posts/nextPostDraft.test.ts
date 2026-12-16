import { describe, expect, it } from "vitest";

import { belongsToPrevious, receiptRedirect } from "./nextPostDraft";

describe("belongsToPrevious (연속 등록)", () => {
  it("drops the local or deferred (photo) draft left by the post being followed", () => {
    // the deferred draft carries the photos of a 로그인 전 draft; it is the same shape here
    const deferred = { createdPostId: 5, title: "이전 물건", photoCount: 2 };
    expect(belongsToPrevious(deferred, 5)).toBe(true);
    expect(belongsToPrevious({ createdPostId: 5 }, 5)).toBe(true);
  });

  it("keeps any other draft: another post's, an unfinished one, or no 연속 등록", () => {
    expect(belongsToPrevious({ createdPostId: 4 }, 5)).toBe(false);
    expect(belongsToPrevious({}, 5)).toBe(false);
    expect(belongsToPrevious({ createdPostId: 5 }, null)).toBe(false);
    expect(belongsToPrevious(null, 5)).toBe(false);
    expect(belongsToPrevious(undefined, 5)).toBe(false);
  });
});

describe("receiptRedirect", () => {
  const now = 1_000_000;
  const receipt = (id: unknown, owner: unknown = 7, expires: unknown = now + 1) => ({ id, owner, expires });

  it("never sends the next item back to the post it follows", () => {
    expect(receiptRedirect(receipt(5), 7, 5, now)).toBeNull();
  });

  it("still resumes the same account's own unexpired receipt otherwise", () => {
    expect(receiptRedirect(receipt(5), 7, null, now)).toBe(5);
    expect(receiptRedirect(receipt(6), 7, 5, now)).toBe(6);
  });

  it("ignores another account's, an expired or a malformed receipt", () => {
    expect(receiptRedirect(receipt(5, 8), 7, null, now)).toBeNull();
    expect(receiptRedirect(receipt(5, 7, now), 7, null, now)).toBeNull();
    expect(receiptRedirect(receipt(5, 7, "later"), 7, null, now)).toBeNull();
    for (const id of [0, -1, 1.5, "5", null]) expect(receiptRedirect(receipt(id), 7, null, now)).toBeNull();
    for (const raw of [null, undefined, "5", 5]) expect(receiptRedirect(raw, 7, null, now)).toBeNull();
  });
});
