"use server";

import { requireUser } from "@/lib/auth/session";
import { confirmReturn, rateReturn, type ReturnFeedbackResult } from "@/lib/posts/returnFeedback";

// R-5 반환 확인 · N-7 만족도. The acting account is always the session's; the
// server decides who may confirm or rate (lib/posts/returnFeedback).
export async function confirmReturnAction(returnId: number): Promise<ReturnFeedbackResult> {
  const user = await requireUser();
  if (!Number.isInteger(returnId) || returnId <= 0) return "not_found";
  return confirmReturn(user.id, returnId);
}

export async function rateReturnAction(returnId: number, rating: string | null): Promise<ReturnFeedbackResult> {
  const user = await requireUser();
  if (!Number.isInteger(returnId) || returnId <= 0) return "not_found";
  return rateReturn(user.id, returnId, rating);
}
