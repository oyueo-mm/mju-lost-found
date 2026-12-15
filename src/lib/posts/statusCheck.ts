import { prisma } from "@/lib/db/prisma";
import { ACTIVE_RECIPIENT_WHERE } from "@/lib/notification/recipients";

import { STATUS_CHECK_MARKS, statusCheckRelatedType, type StatusCheckBoard, type StatusCheckMark } from "./statusCheckCodes";

// 오래된 글 상태 확인 알림 (단계 4 전환 R-3, docs/SERVICE_IMPROVEMENT_CANDIDATES.md):
// a post still open 14 and again 30 days after it was registered gets one
// in-app notification to its author asking whether the item was found, so
// a finished hand-over is marked done (completion figures, stale listings).
//
// - Runs inside the existing daily cron (api/admin/settings GET), bounded per run.
// - Only posts registered within STATUS_CHECK_WINDOW_DAYS after each mark, so
//   switching this on never sweeps every old post at once, and a missed cron
//   day is caught up the next day.
// - Authors whose account is deactivated (탈퇴) get nothing: the recipient
//   query is filtered with ACTIVE_RECIPIENT_WHERE like every other fan-out
//   (notification/recipients.ts). A suspended author is still reminded.
// - Open, not removed, not temporarily hidden; 습득물 kept by an institution
//   (custody organization or a pending transfer) are left to that institution.
// - Once per post and mark: the Notification unique key (user, type,
//   relatedType, relatedId) with relatedType "<board>_post_check_<days>" and
//   relatedId = the post id. No new table or column, no web push.
// - Reuses NotificationType POST_MANAGED ("물품 처리 안내"), which already
//   links lost_post/found_post targets (notifications/resolveHref.ts).

export const STATUS_CHECK_WINDOW_DAYS = 3;
export const STATUS_CHECK_MAX_PER_RUN = 300; // per board and mark
const DAY_MS = 24 * 60 * 60 * 1000;

const TEXT: Record<StatusCheckBoard, { title: string; content: (days: number, title: string) => string }> = {
  lost: {
    title: "잃어버린 물건을 찾으셨나요?",
    content: (days, title) => `'${title}' 글을 올린 지 ${days}일이 지났어요. 찾으셨다면 글에서 '찾음'으로 바꿔 주세요. 다른 분들이 헛걸음하지 않도록 도와줘요.`,
  },
  found: {
    title: "주운 물건을 주인에게 돌려주셨나요?",
    content: (days, title) => `'${title}' 글을 올린 지 ${days}일이 지났어요. 돌려주셨다면 글에서 '완료'로 바꿔 주세요. 아직이라면 그대로 두셔도 돼요.`,
  },
};
const TITLE_MAX = 40;
const shortTitle = (title: string) => (title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX)}…` : title);

export function statusCheckWindow(days: StatusCheckMark, now: Date): { gte: Date; lte: Date } {
  return { gte: new Date(now.getTime() - (days + STATUS_CHECK_WINDOW_DAYS) * DAY_MS), lte: new Date(now.getTime() - days * DAY_MS) };
}

export type StatusCheckResult = Record<`${StatusCheckBoard}.${StatusCheckMark}`, number>;

export async function sendStatusChecks(now = new Date()): Promise<StatusCheckResult> {
  const result = {} as StatusCheckResult;
  for (const days of STATUS_CHECK_MARKS) {
    const createdAt = statusCheckWindow(days, now);
    const [lost, found] = await Promise.all([
      prisma.lostPost.findMany({
        where: { createdAt, status: "SEARCHING", removedAt: null, tempHiddenAt: null, user: ACTIVE_RECIPIENT_WHERE },
        select: { id: true, userId: true, title: true },
        orderBy: { createdAt: "asc" },
        take: STATUS_CHECK_MAX_PER_RUN,
      }),
      prisma.foundPost.findMany({
        where: { createdAt, status: "KEEPING", removedAt: null, tempHiddenAt: null, custodyOrganizationId: null, pendingTransferOrganizationId: null, user: ACTIVE_RECIPIENT_WHERE },
        select: { id: true, userId: true, title: true },
        orderBy: { createdAt: "asc" },
        take: STATUS_CHECK_MAX_PER_RUN,
      }),
    ]);
    for (const [board, posts] of [["lost", lost], ["found", found]] as const) {
      const created = posts.length
        ? await prisma.notification.createMany({
            data: posts.map((p) => ({
              userId: p.userId,
              type: "POST_MANAGED" as const,
              title: TEXT[board].title,
              content: TEXT[board].content(days, shortTitle(p.title)),
              relatedType: statusCheckRelatedType(board, days),
              relatedId: p.id,
            })),
            skipDuplicates: true,
          })
        : { count: 0 };
      result[`${board}.${days}`] = created.count;
    }
  }
  return result;
}
