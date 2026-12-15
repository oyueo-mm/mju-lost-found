import { parseStatusCheckRelatedType, type StatusCheckBoard } from "@/lib/posts/statusCheckCodes";

// 관리자 대시보드 > 반환: 오래된 글 상태 확인 알림 (R-3). Read from rows that
// already exist -- the Notification rows the daily cron created and the
// posts' real status transitions (PostStatusChange, from an open status to
// 찾음/완료). Nothing new is collected. "7일 안 완료" is counted only for
// notifications at least 7 days old (younger ones are still 진행 중), and
// says nothing about whether the notification caused it.

export const STATUS_CHECK_FOLLOW_DAYS = 7;
const FOLLOW_MS = STATUS_CHECK_FOLLOW_DAYS * 24 * 60 * 60 * 1000;

export type StatusCheckNotice = { relatedType: string | null; relatedId: number | null; createdAt: Date };
export type DoneChange = { postType: string; postId: number; createdAt: Date };
export type StatusCheckReport = {
  sent: number; // in the period
  matured: number; // of those, sent at least 7 days ago
  doneWithin: number; // of the matured, marked done within 7 days after the notification
};

export function statusCheckReportOf(notices: StatusCheckNotice[], changes: DoneChange[], now: number): StatusCheckReport {
  const doneAt = new Map<string, number[]>();
  for (const c of changes) {
    const key = `${c.postType}:${c.postId}`;
    doneAt.set(key, [...(doneAt.get(key) ?? []), c.createdAt.getTime()]);
  }
  let sent = 0, matured = 0, doneWithin = 0;
  for (const n of notices) {
    const parsed = parseStatusCheckRelatedType(n.relatedType);
    if (!parsed || n.relatedId === null) continue;
    sent++;
    const at = n.createdAt.getTime();
    if (at + FOLLOW_MS > now) continue;
    matured++;
    if ((doneAt.get(`${parsed.board}:${n.relatedId}`) ?? []).some((t) => t >= at && t <= at + FOLLOW_MS)) doneWithin++;
  }
  return { sent, matured, doneWithin };
}

export const statusCheckPosts = (notices: StatusCheckNotice[]): Record<StatusCheckBoard, number[]> => {
  const out: Record<StatusCheckBoard, number[]> = { lost: [], found: [] };
  for (const n of notices) {
    const parsed = parseStatusCheckRelatedType(n.relatedType);
    if (parsed && n.relatedId !== null) out[parsed.board].push(n.relatedId);
  }
  return out;
};
