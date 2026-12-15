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
  // the finished Monday-to-Sunday weeks inside the chosen period that the
  // counts cover (null: none, so nothing is shown -- see routeWeeks)
  window: RouteWindow | null;
  member: { lost: RouteCounts; found: RouteCounts };
  internal: { lost: RouteCounts; found: RouteCounts };
};

const ROUTE_RE = /^return\.route\.v1\.(lost|found)\.([a-z]+)\.(member|internal)$/;
const zero = (): RouteCounts => Object.fromEntries(RETURN_ROUTES.map((r) => [r, 0])) as RouteCounts;

export function returnRouteReportOf(
  totals: Iterable<[string, number]>,
  since: string | null,
  memberSince: string | null = since,
  window: RouteWindow | null = null,
): ReturnRouteReport {
  const out: ReturnRouteReport = { since, memberSince, window, member: { lost: zero(), found: zero() }, internal: { lost: zero(), found: zero() } };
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
// period, two overlapping periods, or a row of a few answers would point
// back at one author's answer. So the counts are summed only over whole
// Monday-to-Sunday weeks that have already ended (routeWeeks): any period
// gives a sum of whole weeks, the difference of two periods is again whole
// weeks, and a week still running never shows a count that grows during the
// day. A row with fewer than RETURN_ROUTE_MIN_ROW answers shows no numbers.
export const RETURN_ROUTE_MIN_ROW = 5;
export type RouteWindow = { from: string; until: string; weeks: number }; // KST days, until exclusive
const DAY_MS = 24 * 60 * 60 * 1000;
const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`);
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
// 0 = Monday ... 6 = Sunday
const weekdayOf = (ms: number) => (new Date(ms).getUTCDay() + 6) % 7;

// The finished weeks (Monday start, KST days) inside [from, until), up to
// `today` (KST day; today's week has not ended). null when there is none.
export function routeWeeks(from: string, until: string, today: string): RouteWindow | null {
  const start = dayMs(from);
  const stop = Math.min(dayMs(until), dayMs(today));
  if (!Number.isFinite(start) || !Number.isFinite(stop)) return null;
  const first = start + ((7 - weekdayOf(start)) % 7) * DAY_MS; // first Monday on or after from
  const last = stop - weekdayOf(stop) * DAY_MS; // last Monday on or before the stop day
  const weeks = Math.round((last - first) / (7 * DAY_MS));
  return weeks >= 1 ? { from: dayOf(first), until: dayOf(last), weeks } : null;
}
export const routeRowShown = (counts: RouteCounts) => routeTotal(counts) >= RETURN_ROUTE_MIN_ROW;
