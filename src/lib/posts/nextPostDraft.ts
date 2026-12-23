// 연속 등록 (단계 4 O-1): what a new post form finds in this browser that
// still belongs to the post it follows (?after=<id>). A post whose photo
// step failed leaves its draft (the local one and the encrypted one kept
// for 지연 로그인, photos included) and a receipt behind; the next item's
// form must neither fill in nor offer that draft, nor be sent back to the
// previous post's edit page by that receipt.

// True for a draft (local or deferred) made for the post this form follows.
export function belongsToPrevious(draft: { createdPostId?: number } | null | undefined, previousPostId: number | null): boolean {
  return previousPostId !== null && draft?.createdPostId === previousPostId;
}

// The post a stored receipt should send this form to, or null: the receipt
// is then removed. Only the same account's unexpired receipt counts, and
// never the one for the post this form follows.
export function receiptRedirect(receipt: unknown, owner: number | null, previousPostId: number | null, now: number): number | null {
  if (!receipt || typeof receipt !== "object") return null;
  const { id, owner: by, expires } = receipt as { id?: unknown; owner?: unknown; expires?: unknown };
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return null;
  if (previousPostId !== null && id === previousPostId) return null;
  return by === owner && typeof expires === "number" && expires > now ? id : null;
}
