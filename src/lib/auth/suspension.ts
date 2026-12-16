import type { User } from "@/generated/prisma/client";

// Mirrors the legacy ui/auth.py::is_user_suspended()/db.is_user_suspended():
// permanent if suspendedUntil is null, otherwise active only until it
// expires. An expired timed suspension reads as "not suspended" without
// writing back to the row -- the suspension record stays for audit
// purposes, this is a read-time computation only.
//
// `now` defaults to the real clock. A caller that already works against a
// fixed instant (retention's runRetention(now)) passes it, so one run judges
// every row at the same moment and a test can pin it without faking Date.
export function isCurrentlySuspended(user: Pick<User, "isSuspended" | "suspendedUntil">, now: Date = new Date()): boolean {
  if (!user.isSuspended) return false;
  if (user.suspendedUntil === null) return true;
  return user.suspendedUntil.getTime() > now.getTime();
}

// Release C (M-1): the acting user of a write on existing content (edit,
// delete, image change, re-embedding, upload token). Services take this
// instead of a bare id so they can refuse a currently suspended account
// themselves -- route handlers pass the User that getCurrentUser() just
// re-read from the DB, never anything from the client.
export type ContentActor = Pick<User, "id" | "isSuspended" | "suspendedUntil">;
