import { RETURN_ROUTE_PREFIX, RETURN_ROUTES, type ReturnRoute } from "@/lib/posts/returnRouteCodes";

// Read side of 반환 경로 (R-2, lib/posts/returnRoute.ts): the optional answers
// given right after marking a post done on its page, as totals by board and
// route. Member answers and staff (internal) answers are kept apart, like
// every other 운영 통계 count; the view shows staff answers only where the
// admin-activity boundary allows.

export type RouteCounts = Record<ReturnRoute, number>;
export type ReturnRouteReport = {
  since: string | null; // first KST day with an answer (null: none yet)
  member: { lost: RouteCounts; found: RouteCounts };
  internal: { lost: RouteCounts; found: RouteCounts };
};

const ROUTE_RE = /^return\.route\.v1\.(lost|found)\.([a-z]+)\.(member|internal)$/;
const zero = (): RouteCounts => Object.fromEntries(RETURN_ROUTES.map((r) => [r, 0])) as RouteCounts;

export function returnRouteReportOf(totals: Iterable<[string, number]>, since: string | null): ReturnRouteReport {
  const out: ReturnRouteReport = { since, member: { lost: zero(), found: zero() }, internal: { lost: zero(), found: zero() } };
  for (const [metric, raw] of totals) {
    const m = ROUTE_RE.exec(metric);
    if (!m || !(RETURN_ROUTES as readonly string[]).includes(m[2])) continue;
    out[m[3] as "member" | "internal"][m[1] as "lost" | "found"][m[2] as ReturnRoute] += Math.max(0, Number(raw) || 0);
  }
  return out;
}

export const RETURN_ROUTE_METRIC_PREFIX = RETURN_ROUTE_PREFIX;
export const routeTotal = (counts: RouteCounts) => RETURN_ROUTES.reduce((s, r) => s + counts[r], 0);
