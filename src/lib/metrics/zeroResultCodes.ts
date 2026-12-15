// 0건 화면의 다음 행동 (S-1): the fixed event names, safe to import anywhere
// (no server modules). Recording: lib/metrics/zeroResult.ts.
//
//   alert          pressed "새 글 알림 받기" (goes to 키워드 알림 with the words filled in)
//   lost_post      pressed "분실물 글 올리기"
//   alert_created  then actually created a keyword alert from that form

export const ZERO_RESULT_EVENTS = ["alert", "lost_post", "alert_created"] as const;
export type ZeroResultEvent = (typeof ZERO_RESULT_EVENTS)[number];
// Not under the "search." names: those are read as search kinds (report.ts).
export const ZERO_RESULT_PREFIX = "conversion.zero_result.v1.";
export const isZeroResultEvent = (value: unknown): value is ZeroResultEvent =>
  typeof value === "string" && (ZERO_RESULT_EVENTS as readonly string[]).includes(value);
