import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db/prisma";

import { previousPeriod } from "./dashboardMeasure";
import { tableAudienceSql } from "./legacyAudience";
import { loadFunnelSteps, loadSearchSuccess, loadTransitions } from "./pathAnalysis";
import { COHORT_MAX_POSTS, returnCohortsOf, type CohortPost, type ReturnCohorts } from "./returnCohort";
import type { SearchSuccess } from "./searchSuccess";
import { FUNNEL_PREFIX, type FunnelColumn } from "./postFunnelReport";
import { loadReport, type Report, type ReportRange } from "./report";
import { RETURN_ROUTE_METRIC_PREFIX, returnRouteReportOf, routeWeeks, type ReturnRouteReport } from "./returnRoutes";
import { loadSearchDemand, type SearchDemandReport } from "./searchDemandReport";
import type { TransitionReport } from "./transitions";
import { STATUS_CHECK_RELATED_TYPES } from "@/lib/posts/statusCheckCodes";
import { statusCheckPosts, statusCheckReportOf, type StatusCheckReport } from "./statusCheckReport";
import { BOT_TRAFFIC_PREFIX } from "./botTraffic";
import { botTrafficReportOf, type BotTrafficReport } from "./botTrafficReport";
import { ZERO_RESULT_PREFIX } from "./zeroResultCodes";
import { zeroResultReportOf, type ZeroResultReport } from "./zeroResultReport";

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
  // 0건 검색 화면에서 누른 다음 행동 (S-1): fixed daily counts, no query, no person
  zeroResult: ZeroResultReport | null;
  // 공개 페이지 서버 요청의 봇 분류 합계 (C-3): fixed class counts, no user agent text
  botTraffic: BotTrafficReport | null;
};
export type OpsDashboard = {
  report: Report;
  previous: Report | null;
  previousDays: number;
  funnel: FunnelColumn[];
  funnelSince: string | null; // first KST day with 게시글 등록 전환 counters in this environment
  transitions: TransitionReport;
  search: SearchDemandReport;
  searchSuccess: SearchSuccess;
  cohorts: ReturnCohorts | null; // null: could not be read
  statusChecks: StatusCheckReport | null; // 오래된 글 상태 확인 알림 (R-3); null: could not be read
  extras: OpsExtras;
};

const kst = (column: string, alias?: string) => Prisma.raw(`((${alias ? `${alias}.` : ""}"${column}" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Seoul')`);
const num = (v: bigint | number | null | undefined) => Number(v ?? 0);
// a DATE column (no time zone): Prisma gives midnight UTC, so the ISO date is the stored day
const dayText = (v: Date | null | undefined) => (v instanceof Date ? v.toISOString().slice(0, 10) : null);
const orNull = async <T>(task: Promise<T>): Promise<T | null> => task.catch(() => null);

// today: KST day, for the 반환 경로 table's finished-weeks window
export async function loadOpsExtras(from: string, until: string, today: string): Promise<OpsExtras> {
  const [returns, custodyFound, staffed, campus, signIns, returnRoutes, zeroResult, botTraffic] = await Promise.all([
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
        // only whole finished weeks are read (lib/metrics/returnRoutes.ts routeWeeks)
        const window = routeWeeks(from, until, today);
        const rows = window
          ? await prisma.metricDaily.groupBy({
              by: ["metric"],
              where: { day: { gte: new Date(`${window.from}T00:00:00Z`), lt: new Date(`${window.until}T00:00:00Z`) }, metric: { startsWith: RETURN_ROUTE_METRIC_PREFIX } },
              _sum: { value: true },
            })
          : [];
        return returnRouteReportOf(rows.map((r) => [r.metric, r._sum.value ?? 0] as [string, number]), dayText(first?.day), dayText(firstMember?.day), window);
      })(),
    ),
    orNull(loadZeroResult(from, until)),
    orNull(loadBotTraffic(from, until)),
  ]);
  return { returns, custodyFound, staffedInstitutions: staffed, campus, signIns, returnRoutes, zeroResult, botTraffic };
}

async function loadBotTraffic(from: string, until: string): Promise<BotTrafficReport> {
  const [rows, first] = await Promise.all([
    prisma.metricDaily.findMany({
      where: { metric: { startsWith: BOT_TRAFFIC_PREFIX }, day: { gte: new Date(`${from}T00:00:00Z`), lt: new Date(`${until}T00:00:00Z`) } },
      select: { metric: true, value: true },
    }),
    prisma.metricDaily.findFirst({ where: { metric: { startsWith: BOT_TRAFFIC_PREFIX } }, orderBy: { day: "asc" }, select: { day: true } }),
  ]);
  return botTrafficReportOf(rows, dayText(first?.day));
}

async function loadZeroResult(from: string, until: string): Promise<ZeroResultReport> {
  const [rows, first] = await Promise.all([
    prisma.metricDaily.findMany({
      where: { metric: { startsWith: ZERO_RESULT_PREFIX }, day: { gte: new Date(`${from}T00:00:00Z`), lt: new Date(`${until}T00:00:00Z`) } },
      select: { metric: true, value: true },
    }),
    prisma.metricDaily.findFirst({ where: { metric: { startsWith: ZERO_RESULT_PREFIX } }, orderBy: { day: "asc" }, select: { day: true } }),
  ]);
  return zeroResultReportOf(rows, dayText(first?.day));
}

// 반환 코호트 (returnCohort.ts): posts registered in [from, until) KST and the
// first status change into done for each. Typed queries; at most
// COHORT_MAX_POSTS posts per board, oldest first (past that the view says
// the cohort was cut).
//
// Only real transitions count as a completion: a row whose status did not
// change (an institution's 보관 장소·인계 on a done post, an author's
// 보관 정보 edit: fromStatus = toStatus = 완료) is not when the post was done --
// the same rule as report.ts COMPLETED_WHERE. A post done before status
// history began keeps "completion time unknown".
const DONE_LABELS = ["찾음", "완료"];
const kstStart = (day: string) => new Date(`${day}T00:00:00+09:00`);

export async function loadReturnCohorts(from: string, until: string, now = Date.now()): Promise<ReturnCohorts | null> {
  try {
    const createdAt = { gte: kstStart(from), lt: kstStart(until) };
    const [lost, found] = await Promise.all([
      prisma.lostPost.findMany({
        where: { createdAt, removedAt: null },
        select: { id: true, createdAt: true, status: true, campus: true },
        orderBy: { createdAt: "asc" },
        take: COHORT_MAX_POSTS + 1,
      }),
      prisma.foundPost.findMany({
        where: { createdAt, removedAt: null },
        select: { id: true, createdAt: true, status: true, campus: true, custodyOrganizationId: true },
        orderBy: { createdAt: "asc" },
        take: COHORT_MAX_POSTS + 1,
      }),
    ]);
    const truncated = lost.length > COHORT_MAX_POSTS || found.length > COHORT_MAX_POSTS;
    lost.splice(COHORT_MAX_POSTS);
    found.splice(COHORT_MAX_POSTS);
    const lostIds = lost.map((p) => p.id);
    const foundIds = found.map((p) => p.id);
    const changes =
      lostIds.length + foundIds.length === 0
        ? []
        : await prisma.postStatusChange.findMany({
            where: {
              toStatus: { in: DONE_LABELS },
              NOT: { fromStatus: { in: DONE_LABELS } },
              OR: [
                ...(lostIds.length ? [{ postType: "lost", postId: { in: lostIds } }] : []),
                ...(foundIds.length ? [{ postType: "found", postId: { in: foundIds } }] : []),
              ],
            },
            select: { postType: true, postId: true, createdAt: true },
          });
    const firstDone = new Map<string, number>();
    for (const c of changes) {
      const key = `${c.postType}:${c.postId}`;
      const at = c.createdAt.getTime();
      if (!firstDone.has(key) || at < firstDone.get(key)!) firstDone.set(key, at);
    }
    const posts: CohortPost[] = [
      ...lost.map((p) => ({ type: "lost" as const, id: p.id, createdAt: p.createdAt, campus: p.campus, custody: false, done: p.status === "FOUND" })),
      ...found.map((p) => ({ type: "found" as const, id: p.id, createdAt: p.createdAt, campus: p.campus, custody: p.custodyOrganizationId !== null, done: p.status === "COMPLETED" })),
    ].map(({ id, ...p }) => {
      const at = p.done ? (firstDone.get(`${p.type}:${id}`) ?? null) : null;
      // a history row older than the post itself (clock skew) is no completion time
      return { ...p, createdAt: p.createdAt.getTime(), doneAt: at !== null && at >= p.createdAt.getTime() ? at : null };
    });
    return { ...returnCohortsOf(posts, now), truncated };
  } catch {
    return null;
  }
}

// 오래된 글 상태 확인 알림 (R-3): notifications sent in the period and whether
// the post was marked done within 7 days after (real transitions only, as above).
export async function loadStatusChecks(from: string, until: string, now = Date.now()): Promise<StatusCheckReport | null> {
  try {
    const notices = await prisma.notification.findMany({
      where: { type: "POST_MANAGED", relatedType: { in: STATUS_CHECK_RELATED_TYPES }, createdAt: { gte: kstStart(from), lt: kstStart(until) } },
      select: { relatedType: true, relatedId: true, createdAt: true },
      orderBy: { createdAt: "asc" },
      take: COHORT_MAX_POSTS,
    });
    const ids = statusCheckPosts(notices);
    const earliest = notices.reduce((min, n) => Math.min(min, n.createdAt.getTime()), Infinity);
    const changes =
      ids.lost.length + ids.found.length === 0
        ? []
        : await prisma.postStatusChange.findMany({
            where: {
              toStatus: { in: DONE_LABELS },
              NOT: { fromStatus: { in: DONE_LABELS } },
              createdAt: { gte: new Date(earliest), lte: new Date(now) },
              OR: [
                ...(ids.lost.length ? [{ postType: "lost", postId: { in: ids.lost } }] : []),
                ...(ids.found.length ? [{ postType: "found", postId: { in: ids.found } }] : []),
              ],
            },
            select: { postType: true, postId: true, createdAt: true },
          });
    return statusCheckReportOf(notices, changes, now);
  } catch {
    return null;
  }
}

export async function loadOpsDashboard(range: ReportRange, today: string): Promise<OpsDashboard> {
  const prev = previousPeriod(range.from, range.until);
  const [report, previous, funnel, funnelFirst, transitions, search, extras, searchSuccess, cohorts, statusChecks] = await Promise.all([
    loadReport(range),
    loadReport({ from: prev.from, until: prev.until, unit: "month" }, { lite: true }).catch(() => null),
    loadFunnelSteps(range.from, range.until),
    prisma.metricDaily
      .findFirst({ where: { metric: { startsWith: FUNNEL_PREFIX } }, orderBy: { day: "asc" }, select: { day: true } })
      .catch(() => null),
    loadTransitions(range.from, range.until),
    loadSearchDemand(range.from, range.until, today),
    loadOpsExtras(range.from, range.until, today),
    loadSearchSuccess(range.from, range.until),
    loadReturnCohorts(range.from, range.until),
    loadStatusChecks(range.from, range.until),
  ]);
  const funnelSince = dayText(funnelFirst?.day);
  return { report, previous, previousDays: prev.days, funnel, funnelSince, transitions, search, searchSuccess, cohorts, statusChecks, extras };
}
