import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db/prisma";

import { previousPeriod } from "./dashboardMeasure";
import { tableAudienceSql } from "./legacyAudience";
import { loadFunnelSteps, loadTransitions } from "./pathAnalysis";
import { FUNNEL_PREFIX, type FunnelColumn } from "./postFunnelReport";
import { loadReport, type Report, type ReportRange } from "./report";
import { RETURN_ROUTE_METRIC_PREFIX, returnRouteReportOf, type ReturnRouteReport } from "./returnRoutes";
import { loadSearchDemand, type SearchDemandReport } from "./searchDemandReport";
import type { TransitionReport } from "./transitions";

// Everything the 운영 통계 dashboard (/admin/stats, 일반 사용자 운영 통계 tab)
// reads, in one parallel load: the period report (the same one the Excel /
// CSV export uses), the previous period's totals for 증감, the step counters
// (게시글 등록 전환, 화면 이동, 검색 낱말) and a few counts read straight from
// the service tables (반환 기록, 기관 보관, 캠퍼스). Aggregates only: no row
// about a person leaves this module.

export type CampusCount = { campus: string; lost: number; found: number };
export type OpsExtras = {
  // PostReturn rows created in the period and not revoked: a hand-over both
  // sides confirmed in a chat room (not every return happens there).
  returns: number | null;
  // 습득물 registered in the period that an institution keeps (custody_organization_id).
  custodyFound: number | null;
  // institutions with at least one active officer, now
  staffedInstitutions: number | null;
  // posts registered in the period by campus, member posts only (같은 기준: 핵심 지표의 게시글 등록)
  campus: CampusCount[] | null;
  // sign-ins in the period: counted members, and the ones left out of member statistics
  // unclassifiedSince / excludedSince: first day ever recorded (any period). These counters start with the release
  // that added them, so a period before that day is 미측정, not 0.
  signIns: { member: number; internal: number; unclassified: number; unclassifiedSince: string | null; excludedSince: string | null } | null;
  // 반환 경로 (R-2): optional answers after a post-page completion, by board and route
  returnRoutes: ReturnRouteReport | null;
};
export type OpsDashboard = {
  report: Report;
  previous: Report | null;
  previousDays: number;
  funnel: FunnelColumn[];
  funnelSince: string | null; // first KST day with 게시글 등록 전환 counters in this environment
  transitions: TransitionReport;
  search: SearchDemandReport;
  extras: OpsExtras;
};

const kst = (column: string, alias?: string) => Prisma.raw(`((${alias ? `${alias}.` : ""}"${column}" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Seoul')`);
const num = (v: bigint | number | null | undefined) => Number(v ?? 0);
// a DATE column (no time zone): Prisma gives midnight UTC, so the ISO date is the stored day
const dayText = (v: Date | null | undefined) => (v instanceof Date ? v.toISOString().slice(0, 10) : null);
const orNull = async <T>(task: Promise<T>): Promise<T | null> => task.catch(() => null);

export async function loadOpsExtras(from: string, until: string): Promise<OpsExtras> {
  const [returns, custodyFound, staffed, campus, signIns, returnRoutes] = await Promise.all([
    orNull(
      prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM "PostReturn" WHERE "revoked_at" IS NULL AND ${kst("created_at")} >= ${from}::date AND ${kst("created_at")} < ${until}::date`.then((r) => num(r[0]?.n)),
    ),
    orNull(
      prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM "FoundPost" WHERE "custody_organization_id" IS NOT NULL AND ${kst("created_at")} >= ${from}::date AND ${kst("created_at")} < ${until}::date`.then((r) => num(r[0]?.n)),
    ),
    orNull(
      prisma.$queryRaw<{ n: bigint }[]>`SELECT count(DISTINCT o."organization_id") AS n FROM "InstitutionOfficer" o JOIN "Organization" g ON g."id" = o."organization_id" WHERE o."active" AND g."status" = 'active'`.then((r) => num(r[0]?.n)),
    ),
    orNull(
      prisma.$queryRaw<{ type: "lost" | "found"; campus: string; n: bigint }[]>`
        SELECT 'lost' AS type, "campus", count(*) AS n FROM "LostPost"
          WHERE ${tableAudienceSql("LostPost")} = 'member' AND ${kst("created_at")} >= ${from}::date AND ${kst("created_at")} < ${until}::date GROUP BY 2
        UNION ALL
        SELECT 'found', "campus", count(*) FROM "FoundPost"
          WHERE ${tableAudienceSql("FoundPost")} = 'member' AND ${kst("created_at")} >= ${from}::date AND ${kst("created_at")} < ${until}::date GROUP BY 2`.then((rows) => {
        const byCampus = new Map<string, CampusCount>();
        for (const r of rows) {
          const row = byCampus.get(r.campus) ?? { campus: r.campus, lost: 0, found: 0 };
          row[r.type] += num(r.n);
          byCampus.set(r.campus, row);
        }
        return [...byCampus.values()].sort((a, b) => b.lost + b.found - (a.lost + a.found) || a.campus.localeCompare(b.campus));
      }),
    ),
    orNull(
      prisma.$queryRaw<
        { member: bigint | null; internal: bigint | null; unclassified: bigint | null; unclassified_since: Date | null; excluded_since: Date | null }[]
      >`
        SELECT sum("value") FILTER (WHERE "metric" LIKE 'auth.login.hour.%') AS member,
               sum("value") FILTER (WHERE "metric" = 'auth.login.internal') AS internal,
               sum("value") FILTER (WHERE "metric" = 'auth.login.unclassified') AS unclassified,
               (SELECT min("day") FROM "OperationalMetricDaily" WHERE "metric" = 'auth.login.unclassified') AS unclassified_since,
               (SELECT min("day") FROM "MetricDaily" WHERE "metric" LIKE 'post_funnel.v1.%.login_excluded') AS excluded_since
        FROM "OperationalMetricDaily"
        WHERE "day" >= ${from}::date AND "day" < ${until}::date
          AND ("metric" LIKE 'auth.login.hour.%' OR "metric" IN ('auth.login.internal', 'auth.login.unclassified'))`.then((r) => ({
        member: num(r[0]?.member),
        internal: num(r[0]?.internal),
        unclassified: num(r[0]?.unclassified),
        unclassifiedSince: dayText(r[0]?.unclassified_since),
        excludedSince: dayText(r[0]?.excluded_since),
      })),
    ),
    orNull(
      (async () => {
        const first = await prisma.metricDaily.findFirst({ where: { metric: { startsWith: RETURN_ROUTE_METRIC_PREFIX } }, orderBy: { day: "asc" }, select: { day: true } });
        const firstMember = await prisma.metricDaily.findFirst({
          where: { metric: { startsWith: RETURN_ROUTE_METRIC_PREFIX, endsWith: ".member" } },
          orderBy: { day: "asc" },
          select: { day: true },
        });
        const rows = await prisma.metricDaily.groupBy({
          by: ["metric"],
          where: { day: { gte: new Date(`${from}T00:00:00Z`), lt: new Date(`${until}T00:00:00Z`) }, metric: { startsWith: RETURN_ROUTE_METRIC_PREFIX } },
          _sum: { value: true },
        });
        return returnRouteReportOf(rows.map((r) => [r.metric, r._sum.value ?? 0] as [string, number]), dayText(first?.day), dayText(firstMember?.day));
      })(),
    ),
  ]);
  return { returns, custodyFound, staffedInstitutions: staffed, campus, signIns, returnRoutes };
}

export async function loadOpsDashboard(range: ReportRange, today: string): Promise<OpsDashboard> {
  const prev = previousPeriod(range.from, range.until);
  const [report, previous, funnel, funnelFirst, transitions, search, extras] = await Promise.all([
    loadReport(range),
    loadReport({ from: prev.from, until: prev.until, unit: "month" }, { lite: true }).catch(() => null),
    loadFunnelSteps(range.from, range.until),
    prisma.metricDaily
      .findFirst({ where: { metric: { startsWith: FUNNEL_PREFIX } }, orderBy: { day: "asc" }, select: { day: true } })
      .catch(() => null),
    loadTransitions(range.from, range.until),
    loadSearchDemand(range.from, range.until, today),
    loadOpsExtras(range.from, range.until),
  ]);
  const funnelSince = dayText(funnelFirst?.day);
  return { report, previous, previousDays: prev.days, funnel, funnelSince, transitions, search, extras };
}
