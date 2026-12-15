import { createHash } from "node:crypto";

import { prisma } from "@/lib/db/prisma";
import { getCurrentUser } from "@/lib/auth/session";
import { classifyActor } from "@/lib/metrics/audience";
import { addDailyCount } from "@/lib/metrics/record";
import { RETURN_ROUTE_PREFIX, RETURN_ROUTE_WINDOW_MS, isReturnRoute, type ReturnRoute } from "./returnRouteCodes";

// 반환 경로 (R-2, docs/SERVICE_IMPROVEMENT_CANDIDATES.md): right after an
// author marks a post 찾음 / 완료 on the post page, they may say how the
// item changed hands (optional, one tap, or skip). Only a daily total per
// board, route and member/staff is kept --
// return.route.v1.<lost|found>.<route>.<member|internal> -- nothing ties
// the answer to the post or the person.
//
// Who may answer: the signed-in author of a post that is done now, whose
// latest status change is their own move into done on the post page (not
// a chat-room completion, which is already a PostReturn) within
// RETURN_ROUTE_WINDOW_MS. One answer per completion on this instance
// (in-memory, by a hash of the completion; an author scripting calls
// against several instances could add a few counts to their own board's
// totals -- the cost of keeping no per-post record).

const DONE = { lost: { status: "FOUND", label: "찾음" }, found: { status: "COMPLETED", label: "완료" } } as const;
const answered = new Map<string, number>(); // completion hash -> answered at

function firstAnswer(key: string, now: number): boolean {
  for (const [k, at] of answered) {
    if (now - at > RETURN_ROUTE_WINDOW_MS) answered.delete(k);
    else break;
  }
  if (answered.has(key)) return false;
  answered.set(key, now);
  if (answered.size > 5000) answered.delete(answered.keys().next().value as string);
  return true;
}

export type ReturnRouteResult = "recorded" | "ignored";

export async function recordReturnRoute(input: unknown, now = Date.now()): Promise<ReturnRouteResult> {
  if (typeof input !== "object" || input === null) return "ignored";
  const { type, id, route } = input as Record<string, unknown>;
  if ((type !== "lost" && type !== "found") || typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0 || !isReturnRoute(route)) return "ignored";
  try {
    const user = await getCurrentUser();
    if (!user) return "ignored";
    const post =
      type === "lost"
        ? await prisma.lostPost.findUnique({ where: { id }, select: { userId: true, status: true } })
        : await prisma.foundPost.findUnique({ where: { id }, select: { userId: true, status: true } });
    if (!post || post.userId !== user.id || post.status !== DONE[type].status) return "ignored";
    const last = await prisma.postStatusChange.findFirst({
      where: { postType: type, postId: id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, toStatus: true, changedByUserId: true, createdAt: true, action: true, reason: true },
    });
    // the post page's own completion only: one made in a chat room is already a recorded return (PostReturn)
    if (!last || last.toStatus !== DONE[type].label || last.changedByUserId !== user.id || last.action !== "owner_status" || last.reason !== null) return "ignored";
    const age = now - last.createdAt.getTime();
    if (age < 0 || age > RETURN_ROUTE_WINDOW_MS) return "ignored";
    const { audience } = await classifyActor(user);
    if (audience !== "member" && audience !== "internal") return "ignored";
    if (!firstAnswer(createHash("sha256").update(`return-route:${last.id}`).digest("base64url"), now)) return "ignored";
    addDailyCount(returnRouteMetric(type, route, audience));
    return "recorded";
  } catch {
    return "ignored"; // statistics never fail the page
  }
}

export function returnRouteMetric(type: "lost" | "found", route: ReturnRoute, audience: "member" | "internal"): string {
  return `${RETURN_ROUTE_PREFIX}${type}.${route}.${audience}`;
}
