"use server";

import { getCurrentUser, requireIdentityReadyUser } from "@/lib/auth/session";

// Run only after saving the browser draft. Authentication, consent, identity
// and their safe return path reuse the existing server gates.
export async function preparePostSubmission(board: "lost" | "found") {
  if (board !== "lost" && board !== "found") throw new Error("Invalid board");
  if (!(await getCurrentUser())) return null;
  const user = await requireIdentityReadyUser("write", `/${board}/new`);
  return user.id;
}
