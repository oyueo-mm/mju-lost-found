import { RETURN_ROUTE_PREFIX, RETURN_ROUTES, type ReturnRoute } from "@/lib/posts/returnRouteCodes";

// Read side of 반환 경로 (R-2, lib/posts/returnRoute.ts): the optional answers
// given right after marking a post done on its page, as totals by board and
// route. Member answers and staff (internal) answers are kept apart, like
// every other 운영 통계 count; the view shows staff answers only where the
// admin-activity boundary allows.

export type RouteCounts = Record<ReturnRoute, number>;
export type ReturnRouteReport = {
  since: string | null; // first KST day with an answer (null: none yet)
  // the same, member answers only: what a viewer outside the admin-activity
  // boundary sees, so the day staff first answered is not shown to them
  memberSince: string | null;
  member: { lost: RouteCounts; found: RouteCounts };
  internal: { lost: RouteCounts; found: RouteCounts };
};

const ROUTE_RE = /^return\.route\.v1\.(lost|found)\.([a-z]+)\.(member|internal)$/;
const zero = (): RouteCounts => Object.fromEntries(RETURN_ROUTES.map((r) => [r, 0])) as RouteCounts;

export function returnRouteReportOf(totals: Iterable<[string, number]>, since: string | null, memberSince: string | null = since): ReturnRouteReport {
  const out: ReturnRouteReport = { since, memberSince, member: { lost: zero(), found: zero() }, internal: { lost: zero(), found: zero() } };
  for (const [metric, raw] of totals) {
    const m = ROUTE_RE.exec(metric);
    if (!m || !(RETURN_ROUTES as readonly string[]).includes(m[2])) continue;
    out[m[3] as "member" | "internal"][m[1] as "lost" | "found"][m[2] as ReturnRoute] += Math.max(0, Number(raw) || 0);
  }
  return out;
}

export const RETURN_ROUTE_METRIC_PREFIX = RETURN_ROUTE_PREFIX;
export const routeTotal = (counts: RouteCounts) => RETURN_ROUTES.reduce((s, r) => s + counts[r], 0);

// Small samples (PR #64 검증): at today's volume a day has a few page-side
// completions, and the completion date is public on the post, so a short
// period or a row of a few answers would point back at one author's answer.
// The table appears only for periods of at least RETURN_ROUTE_MIN_DAYS days,
// and a row with fewer than RETURN_ROUTE_MIN_ROW answers shows no numbers.
export const RETURN_ROUTE_MIN_DAYS = 7;
export const RETURN_ROUTE_MIN_ROW = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
export function periodDays(from: string, until: string): number {
  const days = (Date.parse(`${until}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS;
  return Number.isFinite(days) ? Math.max(0, Math.round(days)) : 0;
}
export const routePeriodShown = (from: string, until: string) => periodDays(from, until) >= RETURN_ROUTE_MIN_DAYS;
export const routeRowShown = (counts: RouteCounts) => routeTotal(counts) >= RETURN_ROUTE_MIN_ROW;
