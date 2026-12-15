// 오래된 글 상태 확인 알림 (R-3): names shared by the sender
// (./statusCheck.ts), the notification link and the dashboard. No server modules.

export const STATUS_CHECK_MARKS = [14, 30] as const;
export type StatusCheckMark = (typeof STATUS_CHECK_MARKS)[number];
export type StatusCheckBoard = "lost" | "found";

export const statusCheckRelatedType = (board: StatusCheckBoard, days: StatusCheckMark) => `${board}_post_check_${days}`;
export const STATUS_CHECK_RELATED_TYPES = (["lost", "found"] as const).flatMap((b) => STATUS_CHECK_MARKS.map((d) => statusCheckRelatedType(b, d)));
const RELATED_RE = /^(lost|found)_post_check_(14|30)$/;
export function parseStatusCheckRelatedType(relatedType: string | null): { board: StatusCheckBoard; days: StatusCheckMark } | null {
  const m = relatedType ? RELATED_RE.exec(relatedType) : null;
  return m ? { board: m[1] as StatusCheckBoard, days: Number(m[2]) as StatusCheckMark } : null;
}
