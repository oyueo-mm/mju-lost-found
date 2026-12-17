"use server";

import { requireUser } from "@/lib/auth/session";
import { confirmReturn, rateReturn, type RateResult, type ReturnFeedbackResult } from "@/lib/posts/returnFeedback";

// R-5 반환 확인 · N-7 만족도. The acting account is always the session's; the
// server decides who may confirm or rate (lib/posts/returnFeedback).
export async function confirmReturnAction(returnId: number): Promise<ReturnFeedbackResult> {
  const user = await requireUser();
  if (!Number.isInteger(returnId) || returnId <= 0) return "not_found";
  return confirmReturn(user.id, returnId);
}

// consent: the separate, optional agreement to link the rating with the
// return record for analysis (required to store a rating; null clears both).
export async function rateReturnAction(returnId: number, rating: string | null, consent = false): Promise<RateResult> {
  const user = await requireUser();
  if (!Number.isInteger(returnId) || returnId <= 0) return "not_found";
  return rateReturn(user.id, returnId, rating, consent === true);
}
