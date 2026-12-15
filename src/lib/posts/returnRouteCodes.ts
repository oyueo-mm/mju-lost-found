// 반환 경로 (R-2): the fixed answers, shared by the post page question, the
// server action and the admin dashboard. Codes only; the words live in the
// i18n dictionaries (post.returnRoute.<code>) and the dashboard labels.

export const RETURN_ROUTES = ["chat", "desk", "direct", "other"] as const;
export type ReturnRoute = (typeof RETURN_ROUTES)[number];
export const isReturnRoute = (value: unknown): value is ReturnRoute => typeof value === "string" && (RETURN_ROUTES as readonly string[]).includes(value);

// How long after marking a post done its author may still answer.
export const RETURN_ROUTE_WINDOW_MS = 30 * 60 * 1000;
// MetricDaily: return.route.v1.<lost|found>.<route>.<member|internal>
export const RETURN_ROUTE_PREFIX = "return.route.v1.";

export const RETURN_ROUTE_LABELS: Record<ReturnRoute, string> = {
  chat: "서비스 채팅으로 연락",
  desk: "경비실·보관 장소에서",
  direct: "다른 연락으로 직접 만남",
  other: "기타",
};
