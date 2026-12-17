"use server";

import { revalidatePath } from "next/cache";

import { requireUser } from "@/lib/auth/session";
import { saveOwnershipCheck, type OwnershipSaveResult } from "@/lib/posts/ownershipCheck";

// N-1 소유 확인 질문 저장·삭제. The acting account is always the session's;
// the server re-checks that it wrote the post (lib/posts/ownershipCheck).
export async function saveOwnershipCheckAction(postId: number, input: { question: string; note: string } | null): Promise<OwnershipSaveResult> {
  const user = await requireUser();
  if (!Number.isInteger(postId) || postId <= 0) return "not_found";
  const result = await saveOwnershipCheck(user.id, postId, input && { question: input.question, note: input.note });
  if (result === "ok") revalidatePath(`/post/${postId}`);
  return result;
}
