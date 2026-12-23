"use server";

import { requireUser } from "@/lib/auth/session";
import { markNotIt, type FeedbackResult } from "@/lib/recommendation/feedback";

// M-5 "이 물건 아니에요". The server re-checks that the session wrote the source post.
export async function markRecommendationNotItAction(sourceType: string, sourceId: number, candidateId: number): Promise<FeedbackResult> {
  const user = await requireUser();
  if ((sourceType !== "lost" && sourceType !== "found") || !Number.isInteger(sourceId) || !Number.isInteger(candidateId) || sourceId <= 0 || candidateId <= 0) return "not_found";
  return markNotIt(user.id, sourceType, sourceId, candidateId);
}
