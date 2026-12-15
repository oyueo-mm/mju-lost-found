"use server";
import { recordReturnRoute } from "@/lib/posts/returnRoute";

// 반환 경로 (R-2): the optional one-tap answer after marking a post done.
// Everything is checked again in recordReturnRoute; the reply says nothing
// beyond whether it was counted.
export async function recordReturnRouteAction(input: unknown): Promise<boolean> {
  return (await recordReturnRoute(input)) === "recorded";
}
