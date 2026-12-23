// Shared, server-only limits for the 키워드 알림 (keyword alert) feature --
// mirrors src/lib/images/config.ts's own "plain constants module, no
// Prisma import" shape so a client component can import the length caps
// directly for its own maxLength props without pulling in the DB layer.
// All of these are re-checked server-side in keywordAlert/service.ts
// regardless of what the client sends (same "never trust the client's own
// request shape alone" rule that module's own comment states).

// A generous-but-bounded cap, same order of magnitude as this app's other
// per-user list caps (e.g. MY_FEEDBACK_CAP) -- this is a personal
// notification-rule list, not something a user would realistically need
// dozens of for a campus lost-and-found app.
export const MAX_KEYWORD_ALERTS_PER_USER = 20;

// Matches aiService.ts's own queryTokens() minimum (>=2 characters) --
// below that, a keyword would match almost any title/description and stop
// being a useful "대표 키워드" filter at all.
export const KEYWORD_MIN_LENGTH = 2;
export const KEYWORD_MAX_LENGTH = 50;

export const MAX_EXCLUDE_KEYWORDS_PER_ALERT = 10;
// Same min/max as the keyword itself -- an exclude keyword is compared the
// exact same way (case-insensitive substring match), so the same length
// floor/ceiling applies for the same reason.
export const EXCLUDE_KEYWORD_MIN_LENGTH = KEYWORD_MIN_LENGTH;
export const EXCLUDE_KEYWORD_MAX_LENGTH = KEYWORD_MAX_LENGTH;

// M-3 알림 기간: 물건을 찾은 뒤에도 알림이 계속 오는 피로를 줄인다. 기간이
// 끝난 알림은 지우지 않고 멈춘다(목록에 "기간 끝남"으로 남아 다시 늘리거나
// 지울 수 있다). "keep"은 수정 때 지금 끝 날짜를 그대로 두는 값이고, 새로
// 만들 때는 "none"(계속 받기)과 같다 -- 기존 동작이 기본값이다.
export const KEYWORD_ALERT_PERIODS = ["keep", "none", "1w", "2w", "1m"] as const;
export type KeywordAlertPeriod = (typeof KEYWORD_ALERT_PERIODS)[number];
const PERIOD_DAYS: Record<Exclude<KeywordAlertPeriod, "keep" | "none">, number> = { "1w": 7, "2w": 14, "1m": 30 };

const DAY_MS = 86_400_000;
const KST_OFFSET_MS = 9 * 3_600_000;

// 오늘(KST) 날짜 "YYYY-MM-DD".
export function kstToday(now: Date = new Date()): string {
  return new Date(now.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);
}

// 선택한 기간 -> 알림을 받는 마지막 날(KST, 그날 포함). null = 끝 없음,
// undefined = 바꾸지 않음("keep"). 언제나 서버 시각으로 계산한다.
export function activeUntilForPeriod(period: KeywordAlertPeriod, now: Date = new Date()): string | null | undefined {
  if (period === "keep") return undefined;
  if (period === "none") return null;
  return new Date(now.getTime() + KST_OFFSET_MS + PERIOD_DAYS[period] * DAY_MS).toISOString().slice(0, 10);
}

// 끝 날짜가 지났는가(그날까지는 받는다).
export function isKeywordAlertExpired(activeUntil: string | null, now: Date = new Date()): boolean {
  return activeUntil !== null && activeUntil < kstToday(now);
}
