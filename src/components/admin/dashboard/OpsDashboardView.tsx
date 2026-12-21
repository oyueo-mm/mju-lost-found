import type { ReactNode } from "react";

import { ApiStatsTable, type ApiStatRow } from "@/components/admin/ApiStatsTable";
import { BarList, GroupedBarChart, Meter, StackedBarChart } from "@/components/admin/StatsCharts";
import { biggestDropLine, FlowRows, FunnelChart, PairBars, RankList } from "@/components/admin/dashboard/charts";
import { BotTrafficView } from "@/components/admin/dashboard/BotTrafficView";
import { ZeroResultView } from "@/components/admin/dashboard/ZeroResultView";
import { Area, Count, DeltaNote, fmt, Group, Kpi, KpiGrid, Note, RateValue, Reveal, State } from "@/components/admin/dashboard/primitives";
import { ReturnRouteView } from "@/components/admin/dashboard/ReturnRouteView";
import { ReturnCohortView } from "@/components/admin/dashboard/ReturnCohortView";
import { StatusCheckView } from "@/components/admin/dashboard/StatusCheckView";
import { describeRoute, methodOf } from "@/lib/metrics/apiRoutes";
import { FREE_LIMITS_MB, METRICS, percentileMs, VISIT_SERIES, type Granularity, type TimingRow } from "@/lib/metrics/dashboard";
import { capacityOutlook, outlookLine } from "@/lib/metrics/capacityOutlook";
import { deltaOf, findSpike, MIN_RATE_SAMPLE, percent, rateOf, runsToday } from "@/lib/metrics/dashboardMeasure";
import { DURATION_BUCKETS, DURATION_LABELS, PAGES_BUCKETS, PAGES_LABELS } from "@/lib/metrics/flow";
import type { OpsDashboard } from "@/lib/metrics/opsDashboard";
import { FUNNEL_STEP_LABELS } from "@/lib/metrics/postFunnelReport";
import {
  apiCoverage,
  bucketSpan,
  formatSeconds,
  isInternalRoute,
  KEYWORD_BASIS_CHANGED_AT,
  meanDuration,
  medianBucket,
  sinceLabel,
  SOURCE_OF,
  summarizeTimings,
  unsplitSearches,
  type Report,
} from "@/lib/metrics/report";
import { DEVICE_KINDS, DEVICE_LABELS, PAGE_KIND_LABELS, REF_SOURCE_LABELS, type PageKind, type RefSource } from "@/lib/metrics/visits";

// 운영 통계 (일반 사용자) as an analysis dashboard: eight areas in the order an
// operator reads them -- 개요 → 방문·유입 → 행동 → 검색 → 등록 → 반환·기관 →
// 서버·비용 → 상세 데이터. Every number comes from loadOpsDashboard (the same
// report as the Excel/CSV export); nothing here estimates a figure that is not
// measured. Planned measures (반환 코호트 R-1, 검색 성공 S-2, CPU 기준선 C-1)
// get their place in the area they belong to (see DASHBOARD_AREAS).

export const DASHBOARD_AREAS = [
  { id: "stats-overview", title: "운영 개요" },
  { id: "stats-traffic", title: "방문·유입" },
  { id: "stats-behavior", title: "사용자 행동·화면 이동" },
  { id: "stats-search", title: "검색·미충족 수요" },
  { id: "stats-posting", title: "게시글 등록·전환" },
  { id: "stats-returns", title: "물품 반환·기관 운영" },
  { id: "stats-server", title: "서버 상태·운영 비용" },
  { id: "stats-details", title: "상세 데이터·내보내기" },
] as const;
type AreaId = (typeof DASHBOARD_AREAS)[number]["id"];
const area = (id: AreaId) => ({ id, index: DASHBOARD_AREAS.findIndex((a) => a.id === id) + 1, title: DASHBOARD_AREAS.find((a) => a.id === id)!.title });

const SEARCH_BOARD_LABELS: Record<string, string> = { all: "통합 검색", lost: "분실물 게시판 검색", found: "습득물 게시판 검색" };
const SEARCH_BOARD_SHORT: Record<string, string> = { all: "통합", lost: "분실물", found: "습득물" };
const UNIT_TEXT: Record<Granularity, string> = { day: "일별", week: "주별", month: "월별" };
const HOUR_LABELS = Array.from({ length: 24 }, (_, h) => `${h}시`);
const DOW_LABELS = ["월", "화", "수", "목", "금", "토", "일"];

const sum = (...values: (number | null)[]) => (values.every((v) => v === null) ? null : values.reduce<number>((a, v) => a + (v ?? 0), 0));
const addSeries = (a: (number | null)[], b: (number | null)[]) => a.map((v, i) => sum(v, b[i]));
const bucketLabel = (start: string, unit: Granularity) => {
  const [, m, d] = start.split("-").map(Number);
  return unit === "month" ? `${start.slice(2, 4)}.${m}` : unit === "week" ? `${m}/${d}~` : `${m}/${d}`;
};

function SeriesTable({ report, columns }: { report: Report; columns: { label: string; values: (number | null)[] }[] }) {
  return (
    <div tabIndex={0} className="overflow-x-auto rounded focus-visible:outline-2 focus-visible:outline-primary">
      <table className="w-full min-w-[640px] whitespace-nowrap text-right text-xs tabular-nums">
        <thead className="text-muted-foreground">
          <tr>
            <th className="py-1.5 pr-2 text-left font-medium">기간</th>
            {columns.map((c) => (
              <th key={c.label} className="py-1.5 pr-2 font-medium">
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {report.buckets
            .map((bucket, i) => ({ bucket, i }))
            .reverse()
            .map(({ bucket, i }) => (
              <tr key={bucket} className="border-t border-border">
                <td className="py-1.5 pr-2 text-left text-foreground">{bucketLabel(bucketSpan(report.range, bucket).from, report.range.unit)}</td>
                {columns.map((c) => (
                  <td key={c.label} className="py-1.5 pr-2">
                    {c.values[i] === null ? <span className="text-muted-foreground">미측정</span> : c.values[i] === 0 ? <span className="text-muted-foreground">0</span> : fmt(c.values[i]!)}
                  </td>
                ))}
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}

function InternalTimingTable({ rows }: { rows: TimingRow[] }) {
  if (rows.length === 0) return <p className="text-xs text-muted-foreground">이 기간에는 기록이 없습니다.</p>;
  return (
    <ul className="flex flex-col gap-2">
      {rows.map((r) => (
        <li key={r.route} className="flex flex-col gap-0.5 border-b border-border pb-2 text-xs last:border-0 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
          <div className="min-w-0">
            <p className="font-medium text-foreground">{describeRoute(r.route)}</p>
            <p className="font-mono text-[11px] text-muted-foreground">{r.route}</p>
          </div>
          <p className="shrink-0 tabular-nums text-muted-foreground">
            {fmt(r.count)}회 · 평균 <b className="font-semibold text-foreground">{fmt(r.avgMs)}ms</b> · p95 {r.p95}
            {r.errors > 0 && <span className="text-destructive"> · 실패 {fmt(r.errors)}</span>}
          </p>
        </li>
      ))}
    </ul>
  );
}

export function OpsDashboardView({
  data,
  periodLabel,
  slots,
  showAdminActivity,
}: {
  data: OpsDashboard;
  periodLabel: string;
  // 관리자 페이지뷰·로그인·검색 합계: only for viewers who may see every admin's activity (stats.admins + 전체 조회),
  // the same boundary as the 관리자 활동 tab. With a handful of admins these are close to per-person activity.
  showAdminActivity: boolean;
  // parts that keep their own controls and URL parameters (rendered by the page)
  slots: { optOut: ReactNode; dayVisits: ReactNode; hourly: ReactNode; categories: ReactNode; exportPanel: ReactNode };
}) {
  const { report, previous, funnel, transitions, search, extras } = data;
  const { core, visit, totals, totalCoverage: cov, flow } = report;
  const unit = report.range.unit;
  const labels = report.buckets.map((b) => bucketLabel(bucketSpan(report.range, b).from, unit));
  const trend = report.buckets.length > 1;
  const inProgress = runsToday(report.range.until, report.today);
  const basis = `직전 ${data.previousDays}일 대비`;
  const pt = previous?.totals;
  const pc = previous?.totalCoverage;
  const compare = (now: number | null, before: number | null | undefined, keys: (keyof Report["totals"])[]) =>
    deltaOf(now, before ?? null, { comparable: !!pc && keys.every((k) => cov[k] === "full" && pc[k] === "full") });
  // A total over a period only partly measured must say so, or it reads as the whole period's (as StatCard did).
  const partial = (...keys: (keyof Report["totals"])[]): string | undefined => {
    const key = keys.find((k) => cov[k] === "partial");
    if (!key) return undefined;
    const source = SOURCE_OF[key];
    // 활성 회원 is also cut at the far end by its retention window, so no single start day describes it
    return key === "active" || !source ? "일부 기간만 집계" : `${sinceLabel(source)}부터 집계`;
  };
  const notes = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(" · ") || undefined;

  // ---------- figures shared by several areas ----------
  const sessionsAll = addSeries(visit.sessionAnon, visit.sessionMember);
  const pvAll = addSeries(visit.pvAnon, visit.pvMember);
  const sessionsTotal = sum(totals.sessionAnon, totals.sessionMember);
  const pvTotal = sum(totals.pvAnon, totals.pvMember);
  const searchAll = core.searchKeyword.map((v, i) => sum(v, core.searchSemantic[i], core.searchImage[i]));
  const searchTotal = sum(totals.searchKeyword, totals.searchSemantic, totals.searchImage);
  const postsAll = addSeries(core.lost, core.found);
  const postsTotal = sum(totals.lost, totals.found);
  const flowSessions = Object.values(flow.flowSessions).reduce((a, n) => a + n, 0);
  const everytime = cov.sessionAnon === "none" ? null : (report.breakdown.refs.find((r) => r.source === "everytime")?.sessions ?? 0);
  const unsplit = unsplitSearches(report);
  const api = apiCoverage(report.range, report.today);
  const apiRows = report.timings.filter((r) => !isInternalRoute(r.route));
  const apiSummary = summarizeTimings(apiRows);
  const embed = summarizeTimings(report.timings.filter((r) => r.route.startsWith("ai:") && r.route.endsWith("-embed")));
  const ping = summarizeTimings(report.timings.filter((r) => r.route === "db:ping"));
  const apiTable: ApiStatRow[] = apiRows.map((r) => {
    const p95 = percentileMs(r.buckets ?? [], 0.95);
    return { route: r.route, method: methodOf(r.route), path: r.route.replace(/^[A-Z]+ /, ""), note: describeRoute(r.route), count: r.count, errors: r.errors, avgMs: r.avgMs, p50: r.p50, p95: r.p95, p95Ms: p95 === null ? null : Number.isFinite(p95) ? p95 : 1e9 };
  });

  // 검색 낱말 counters (search.demand.*): their own start, separate from 검색 이용량
  // `since` is the environment's first day ever: a period that ends before it is 미측정 (the loaders then return an
  // empty report that still carries `since`), so judge by the period, as the funnel does.
  const demandMeasured = search.since !== null && search.since < report.range.until;
  const transitionsMeasured = transitions.since !== null && transitions.since < report.range.until;
  // 테스트 모드 계정 로그인 counter starts with its release; until its first record we cannot tell "none yet" from
  // "not counted yet", so both read 미측정.
  const unclassifiedSince = extras.signIns?.unclassifiedSince ?? null;
  const unclassifiedMeasured = unclassifiedSince !== null && unclassifiedSince < report.range.until;
  const excludedSince = extras.signIns?.excludedSince ?? null;
  const demandPartial = demandMeasured && search.since! > report.range.from ? `${search.since}부터 집계` : undefined;
  const transitionsPartial = transitionsMeasured && transitions.since! > report.range.from ? `${transitions.since}부터 집계` : undefined;
  const demand = search.boards.reduce((a, b) => ({ searches: a.searches + b.searches, zero: a.zero + b.zero, other: a.other + b.other }), { searches: 0, zero: 0, other: 0 });
  const searchScreen = transitions.screens.find((s) => s.kind === "search");
  const searchToPost = searchScreen?.next.find((n) => n.to === "post")?.count ?? 0;
  const searchNext = searchScreen ? searchScreen.outbound + searchScreen.exits : 0;
  // 검색 성공 (30분 내 상세): its own start day, like the other step counters
  const searchSuccess = data.searchSuccess;
  const searchSuccessMeasured = searchSuccess.since !== null && searchSuccess.since < report.range.until;
  const searchSuccessPartial = searchSuccessMeasured && searchSuccess.since! > report.range.from ? `${searchSuccess.since}부터 집계` : undefined;

  // 게시글 등록 전환
  const funnelMeasured = data.funnelSince !== null && data.funnelSince < report.range.until;
  const guest = funnel.filter((c) => c.cohort === "guest");
  const stageSum = (step: string) => guest.reduce((a, c) => a + (c.stages.find((s) => s.step === step)?.count ?? 0), 0);
  const funnelExcluded = guest.reduce((a, c) => a + c.excluded, 0);
  const guestEnter = stageSum("enter");
  const guestDone = stageSum("complete");
  const loginAsked = stageSum("login_start") - funnelExcluded;
  const loginOk = stageSum("login_success");
  // an entry stays open for 24 hours (KST day of entry): the last two days may still finish
  const cohortOpen = report.range.until > addDaysIso(report.today, -1);

  // ---------- 살펴볼 점: only from figures with enough samples ----------
  const insights: ReactNode[] = [];
  for (const line of funnel.map(biggestDropLine).filter((l): l is string => l !== null).slice(0, 2)) insights.push(`등록 전환 — ${line}`);
  if (search.unmet[0]) insights.push(`결과 없는 검색이 가장 많은 낱말: ‘${search.unmet[0].term}’(${SEARCH_BOARD_LABELS[search.unmet[0].board]}) ${fmt(search.unmet[0].zero)}회`);
  // 급증: one bucket far above the usual (홍보·행사 직후). The bucket still running is left out.
  const running = report.range.until > report.today;
  const spike = findSpike(sessionsAll.map((v, i) => (running && i === sessionsAll.length - 1 ? null : v)));
  if (spike) {
    const at = bucketLabel(bucketSpan(report.range, report.buckets[spike.index]).from, report.range.unit);
    insights.push(`방문이 ${at}${report.range.unit === "month" ? "월" : report.range.unit === "week" ? "부터 한 주" : ""}에 ${fmt(spike.value)}회로 평소(${fmt(Math.round(spike.base))}회)의 약 ${spike.ratio.toFixed(1)}배였습니다 — 유입 경로·UTM에서 어떤 홍보였는지 확인하세요.`);
  }
  const zeroRate = rateOf(demandMeasured ? demand.zero : null, demandMeasured ? demand.searches : null);
  if (zeroRate.kind === "rate" && zeroRate.value >= 0.3) insights.push(`검색 ${fmt(demand.searches)}회 중 ${percent(zeroRate.value)}가 결과 0건이었습니다.`);
  if (apiSummary.errorRate !== null && apiSummary.errorRate >= 0.01 && apiSummary.count >= 100) insights.push(`API 오류율(5xx) ${percent(apiSummary.errorRate, 1)} — 서버 상태에서 경로별로 확인하세요.`);
  const capacity = report.capacity ? capacityOutlook(report.capacity, report.capacity.trendBase ?? null, FREE_LIMITS_MB) : null;
  if (capacity) {
    const { db, storage: st } = capacity;
    const levels = [db.level, st.level];
    if (levels.includes("plan")) insights.push(`저장 용량: DB ${percent(db.ratio)} · 사진 ${percent(st.ratio)} — 유료 전환 검토 기준(70%)에 닿았습니다(운영 문서 13장, 소유자 승인 사항).`);
    else if (levels.includes("soon")) {
      const days = Math.min(...[db.daysToPlan, st.daysToPlan].filter((d): d is number => d !== null));
      insights.push(`저장 용량: 지금 속도면 약 ${fmt(days)}일 뒤 무료 한도의 70%(유료 전환 검토 기준)에 닿습니다.`);
    } else if (levels.includes("watch")) insights.push(`저장 용량: DB ${percent(db.ratio)} · 사진 ${percent(st.ratio)} 사용(무료 한도 기준, 60%부터 주의).`);
  }
  if (flow.issues.length) insights.push(`체류·이탈 집계에 불일치 ${flow.issues.length}건이 있습니다(사용자 행동 영역 참고).`);

  const coverageHelp = (
    <ul>
      <li>
        <b>미측정</b>: 그 지표를 모으기 전 기간(0건과 다름). 검색·활성 회원·응답 시간은 {sinceLabel("ops")}부터, 방문 통계와 검색의 로그인 구분은 {sinceLabel("visit")}부터 집계됩니다. 활성 회원은 400일만 보관합니다.
      </li>
      <li>
        <b>0</b>: 집계 중이었지만 기록이 없었던 경우. <b>표본 부족</b>: 분모가 {MIN_RATE_SAMPLE}건 미만이라 비율을 계산하지 않은 경우(건수는 그대로 표시).
      </li>
      <li>
        <b>진행 중</b>: 오늘이 포함된 기간은 지금까지의 값입니다. 게시글 등록 전환은 진입 후 24시간 동안 결과가 더 붙습니다.
      </li>
      <li>
        <b>증감</b>: 같은 길이의 직전 기간과 비교합니다. 두 기간이 모두 측정된 경우에만 계산하고, 직전 값이 10 미만이면 비율 대신 건수 차이로 보여 줍니다.
      </li>
      <li>
        <b>집계 제외</b>: 관리자 계정과 &lsquo;내 방문 통계에서 제외&rsquo;를 켠 브라우저, Google 테스트 모드로만 들어온 학교 밖 계정, 자동화 브라우저·크롤러는 일반 사용자 통계에 넣지 않습니다.
      </li>
      <li>일반 통계는 활동 당시 일반 회원이던 기록을 집계합니다. 역할 기록 도입(2026-11-03) 전 기록은 관리자 지정·해제 이력으로 당시 역할을 확인하고, 확인할 수 없는 기록은 분류 불명으로 뺍니다. 서버 요청량은 전체 요청 기준입니다.</li>
    </ul>
  );

  return (
    <>
      {/* ---------------- 1. 운영 개요 ---------------- */}
      <Area {...area("stats-overview")} summary={`${periodLabel}의 핵심 지표와 직전 같은 기간 대비 변화입니다.${inProgress ? " 오늘 값은 지금까지 쌓인 값입니다." : ""}`} help={coverageHelp}>
        <KpiGrid columns="lg:grid-cols-3 2xl:grid-cols-6">
          <Kpi emphasis label="방문 세션" value={<Count value={sessionsTotal} unit="회" />} delta={<DeltaNote delta={compare(sessionsTotal, sum(pt?.sessionAnon ?? null, pt?.sessionMember ?? null), ["sessionAnon", "sessionMember"])} basis={basis} />} note={partial("sessionAnon", "sessionMember")} trend={trend ? sessionsAll : undefined} help={<p>방문 횟수입니다(사람 수 아님). 30분 넘게 조회가 없거나 날짜가 바뀌면 새 방문으로 셉니다. 관리자·통계 제외 브라우저는 빠집니다.</p>} />
          <Kpi emphasis label="활성 회원" value={<Count value={totals.active} unit="명" />} delta={<DeltaNote delta={compare(totals.active, pt?.active, ["active"])} basis={basis} />} note={partial("active")} trend={trend ? core.active : undefined} help={<p>기간 안에 로그인 상태로 이용한 서로 다른 회원 수(관리자 제외). 탈퇴하면 그 회원의 기록이 지워져 지난 기간 값도 줄 수 있습니다.</p>} />
          <Kpi emphasis label="신규 가입" value={<Count value={totals.signups} unit="명" />} delta={<DeltaNote delta={compare(totals.signups, pt?.signups, ["signups"])} basis={basis} unit="명" />} note={partial("signups")} trend={trend ? core.signups : undefined} />
          <Kpi emphasis label="게시글 등록" value={<Count value={postsTotal} unit="건" />} delta={<DeltaNote delta={compare(postsTotal, sum(pt?.lost ?? null, pt?.found ?? null), ["lost", "found"])} basis={basis} unit="건" />} note={notes(partial("lost", "found"), `분실 ${fmt(totals.lost ?? 0)} · 습득 ${fmt(totals.found ?? 0)}`)} trend={trend ? postsAll : undefined} />
          <Kpi emphasis label="검색 이용" value={<Count value={searchTotal} unit="회" />} delta={<DeltaNote delta={compare(searchTotal, sum(pt?.searchKeyword ?? null, pt?.searchSemantic ?? null, pt?.searchImage ?? null), ["searchKeyword", "searchSemantic", "searchImage"])} basis={basis} />} note={notes(partial("searchKeyword", "searchSemantic", "searchImage"), "키워드·AI·이미지 검색, 로그인 회원 포함")} trend={trend ? searchAll : undefined} />
          <Kpi emphasis label="작성자 완료 표시" value={<Count value={totals.completed} unit="건" />} delta={<DeltaNote delta={compare(totals.completed, pt?.completed, ["completed"])} basis={basis} unit="건" />} note={notes(partial("completed"), "실제 반환을 확인한 수치 아님")} trend={trend ? core.completed : undefined} />
        </KpiGrid>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <Group title="살펴볼 점" note={`표본이 ${MIN_RATE_SAMPLE}건 이상인 지표에서만 고릅니다.`}>
            {insights.length ? (
              <ul className="flex flex-col gap-2 text-sm text-foreground">
                {insights.map((line, i) => (
                  <li key={i} className="flex gap-2">
                    <span aria-hidden className="mt-2 inline-block size-1.5 shrink-0 rounded-full bg-primary" />
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">이 기간에는 따로 짚을 만한 변화가 없습니다.</p>
            )}
          </Group>
          <Group
            title="집계에서 뺀 이용"
            note="아래 이용은 위 숫자에 들어가지 않습니다."
            help={
              <ul>
                <li>관리자 계정으로 본 화면과 관리자 로그인은 관리자 활동 탭에서 따로 봅니다{showAdminActivity ? "" : "(관리자 활동 전체 조회 권한이 있어야 여기에도 합계가 보입니다)"}.</li>
                <li>
                  학교 계정이 아닌 Google 계정은 테스트 모드에서만 로그인할 수 있으며, 실제 이용자가 아니라서 로그인 완료·게시글 등록 전환의 로그인 성공·완료에 넣지 않습니다. 이 로그인 횟수는{" "}
                  {unclassifiedSince ? `${unclassifiedSince}부터` : "이 기능이 배포된 뒤 첫 기록부터"} 따로 세며, 그 전 기간은 미측정입니다.
                </li>
                <li>관리자가 한 번이라도 로그인한 브라우저는 &lsquo;내 방문 통계에서 제외&rsquo;가 자동으로 켜져, 로그아웃한 뒤의 방문·작성 시도도 세지 않습니다.</li>
              </ul>
            }
          >
            <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5 text-xs">
              {showAdminActivity && (
                <>
                  <dt className="text-muted-foreground">관리자 페이지뷰</dt>
                  <dd className="text-right tabular-nums text-foreground"><Count value={totals.internalPv} unit="회" /></dd>
                  <dt className="text-muted-foreground">관리자 로그인</dt>
                  <dd className="text-right tabular-nums text-foreground">{extras.signIns ? <Count value={extras.signIns.internal} unit="회" /> : <State kind="unmeasured" />}</dd>
                </>
              )}
              <dt className="text-muted-foreground">테스트 모드 계정 로그인</dt>
              <dd className="text-right tabular-nums text-foreground">
                {unclassifiedMeasured ? (
                  <>
                    <Count value={extras.signIns!.unclassified} unit="회" />
                    {unclassifiedSince! > report.range.from && <span className="block text-[11px] text-muted-foreground">{unclassifiedSince}부터</span>}
                  </>
                ) : (
                  <State kind="unmeasured" />
                )}
              </dd>
              {showAdminActivity && (
                <>
                  <dt className="text-muted-foreground">관리자 검색</dt>
                  <dd className="text-right tabular-nums text-foreground"><Count value={report.internalSearches} unit="회" /></dd>
                </>
              )}
            </dl>
            <div className="pt-1">{slots.optOut}</div>
          </Group>
        </div>
      </Area>

      {/* ---------------- 2. 방문·유입 ---------------- */}
      <Area
        {...area("stats-traffic")}
        summary="얼마나 들어왔고, 어디서 왔고, 어떤 기기로 보는지입니다."
        help={
          <ul>
            <li>방문 세션은 첫 화면을 볼 때의 로그인 여부로 나눕니다. 방문 도중 로그인하면 &lsquo;비로그인으로 시작&rsquo;한 방문이고, 로그인한 뒤 본 화면은 로그인 페이지뷰입니다.</li>
            <li>브라우저가 실제로 화면을 연 경우만 셉니다(미리 불러오기·크롤러·자동화 브라우저 제외, 같은 화면 안의 필터·페이지 이동은 새 조회 아님).</li>
            <li>한 사람이 기기 두 대로 들어오면 두 번 셉니다. IP·전체 URL·회원 정보는 저장하지 않고, 유입 경로는 정한 분류로만, UTM은 영문·숫자 값만 셉니다.</li>
          </ul>
        }
      >
        <KpiGrid>
          <Kpi label="방문 세션" value={<Count value={sessionsTotal} unit="회" />} note={notes(partial("sessionAnon", "sessionMember"), totals.sessionMember !== null && sessionsTotal ? `로그인 상태로 시작 ${percent(totals.sessionMember / sessionsTotal)}` : undefined)} />
          <Kpi label="페이지뷰" value={<Count value={pvTotal} unit="회" />} delta={<DeltaNote delta={compare(pvTotal, sum(pt?.pvAnon ?? null, pt?.pvMember ?? null), ["pvAnon", "pvMember"])} basis={basis} />} note={partial("pvAnon", "pvMember")} />
          <Kpi label="방문당 페이지뷰" value={sessionsTotal && pvTotal !== null ? (pvTotal / sessionsTotal).toFixed(1) : <State kind="none" text="-" />} note="페이지뷰 ÷ 방문 세션" />
          <Kpi label="에브리타임에서 온 방문" value={<Count value={everytime} unit="회" />} note={notes(partial("sessionAnon"), everytime !== null && sessionsTotal ? `전체 방문의 ${percent(everytime / sessionsTotal)} · 리퍼러 기준` : undefined)} help={<p>리퍼러(이전 페이지 주소)가 에브리타임인 방문입니다. UTM 링크와 앱 안 브라우저로 온 방문은 날짜별 방문 분석의 유입 경로에서 따로 봅니다.</p>} />
        </KpiGrid>
        {trend ? (
          <div className="grid gap-6 md:grid-cols-2">
            <StackedBarChart title="방문 세션" unit="회" labels={labels} coverage={report.coverage.sessionAnon} inProgress={inProgress} series={[{ label: "로그인 상태로 시작", values: visit.sessionMember, tone: 1 }, { label: "비로그인으로 시작", values: visit.sessionAnon, tone: 2 }]} />
            <StackedBarChart title="페이지뷰" unit="회" labels={labels} coverage={report.coverage.pvAnon} inProgress={inProgress} series={[{ label: "로그인", values: visit.pvMember, tone: 1 }, { label: "비로그인", values: visit.pvAnon, tone: 2 }]} />
          </div>
        ) : (
          <Note>하루만 고른 경우 추이 그래프 없이 합계만 보여 줍니다. 그날의 시간대별 방문과 전날 비교는 아래 날짜별 방문 분석에서 볼 수 있습니다.</Note>
        )}
        <div className="grid gap-6 md:grid-cols-2">
          <Group title="유입 경로" note={`방문 세션 기준 리퍼러 분류 · ${sinceLabel("visit")}부터`} help={<p>리퍼러 도메인으로 나눈 값입니다(UTM 우선 없음). UTM을 우선한 유입 출처와 로그인 비교는 날짜별 방문 분석의 유입 경로에 있으며, 수집 시작일이 달라 두 값을 더하거나 섞지 않습니다.</p>}>
            <BarList rows={report.breakdown.refs.map((r) => ({ label: REF_SOURCE_LABELS[r.source as RefSource] ?? r.source, value: r.sessions }))} empty={cov.sessionAnon === "none" ? "미측정 기간입니다." : "아직 기록이 없습니다."} />
          </Group>
          <Group title="홍보 링크(UTM)" note="utm_source·utm_campaign이 붙은 방문 세션" help={<p>홍보 링크에 ?utm_source=everytime&amp;utm_campaign=launch 처럼 붙이면 출처·캠페인별로 집계됩니다. 비율의 분모는 그 태그가 붙은 방문 세션입니다.</p>}>
            {report.breakdown.utmSources.length === 0 && report.breakdown.utmCampaigns.length === 0 ? (
              <p className="text-xs text-muted-foreground">{cov.sessionAnon === "none" ? "미측정 기간입니다." : "UTM이 붙은 방문이 아직 없습니다."}</p>
            ) : (
              <div className="flex flex-col gap-4">
                {(
                  [
                    ["출처(utm_source)", report.breakdown.utmSources],
                    ["캠페인(utm_campaign)", report.breakdown.utmCampaigns],
                  ] as const
                ).map(([title, list]) => (
                  <div key={title} className="flex flex-col gap-1.5">
                    <p className="text-[11px] font-medium text-muted-foreground">{title}</p>
                    <BarList rows={list.map((r) => ({ label: r.value, value: r.sessions }))} empty="이 태그가 붙은 방문이 없습니다." />
                  </div>
                ))}
              </div>
            )}
          </Group>
        </div>
        <div className="grid gap-6 md:grid-cols-2">
          <Group
            title="접속 기기"
            note={report.device.since ? `방문 세션 기준 · ${report.device.since}부터 집계` : "아직 기기별 기록이 없습니다."}
            help={
              <ul>
                <li>User-Agent와 모바일 여부 힌트(Client Hints)로 기기 종류만 나눕니다. 원본 값이나 기기 식별자는 저장하지 않습니다.</li>
                <li>iPad는 Mac과 같은 User-Agent를 보내므로 터치 화면이 있는 Mac 환경을 태블릿으로 셉니다. Windows 터치 노트북, 모바일의 &lsquo;데스크톱 사이트&rsquo;는 PC로 셉니다.</li>
                <li>Android는 User-Agent에 Mobile이 없으면 태블릿입니다. TV·게임기·알 수 없는 브라우저는 기타·미확인입니다.</li>
              </ul>
            }
          >
            {report.device.totalCoverage === "none" ? (
              <p className="text-xs text-muted-foreground">미측정 기간입니다.</p>
            ) : (
              <>
                <BarList rows={DEVICE_KINDS.map((k) => ({ label: DEVICE_LABELS[k], value: report.device.totals.session[k] ?? 0 }))} />
                <Reveal label="기기별 추이·페이지뷰 보기">
                  {trend && <StackedBarChart title="기기별 방문 세션" unit="회" labels={labels} coverage={report.device.coverage} inProgress={inProgress} series={DEVICE_KINDS.map((k, i) => ({ label: DEVICE_LABELS[k], values: report.device.session[k], tone: ([1, 2, 3, 4] as const)[i] }))} />}
                  <p className="text-[11px] font-medium text-muted-foreground">기기별 페이지뷰</p>
                  <BarList rows={DEVICE_KINDS.map((k) => ({ label: DEVICE_LABELS[k], value: report.device.totals.pv[k] ?? 0 }))} />
                </Reveal>
              </>
            )}
          </Group>
          <Group title="많이 본 화면" note="페이지뷰 상위 8개 · 비로그인+로그인">
            <BarList
              total={pvTotal ?? undefined}
              rows={report.breakdown.pages.slice(0, 8).map((p) => ({ label: PAGE_KIND_LABELS[p.kind as PageKind] ?? p.kind, value: p.anon + p.member, note: `로그인 ${fmt(p.member)}` }))}
              empty={cov.pvAnon === "none" ? "미측정 기간입니다." : "아직 기록이 없습니다."}
            />
          </Group>
        </div>
        <div id="day-visits" data-stats-section="날짜별 방문 분석" data-stats-level="2" tabIndex={-1} className="scroll-mt-[calc(var(--header-height)+4rem)] border-t border-border pt-6 focus:outline-none xl:scroll-mt-[calc(var(--header-height)+1rem)]">
          {slots.dayVisits}
        </div>
        <div id="hourly" data-stats-section="시간대 분석" data-stats-level="2" tabIndex={-1} className="scroll-mt-[calc(var(--header-height)+4rem)] border-t border-border pt-6 focus:outline-none xl:scroll-mt-[calc(var(--header-height)+1rem)]">
          {slots.hourly}
        </div>
      </Area>

      {/* ---------------- 3. 사용자 행동·화면 이동 ---------------- */}
      <Area
        {...area("stats-behavior")}
        summary="방문이 어느 화면에서 시작해 어디로 이어지고 어디서 끝나는지입니다. 체류 시간과 종료 화면은 추정치입니다."
        help={
          <ul>
            <li>체류 시간은 방문의 첫 화면부터 마지막으로 확인된 활동(화면 조회, 또는 화면이 보이는 동안의 터치·클릭·스크롤·키 입력)까지입니다. 탭이 백그라운드에 있으면 늘지 않고, 평균에는 한 방문당 최대 60분만 넣습니다.</li>
            <li>브라우저가 마지막 활동을 보내기 전에 닫히면 다음 방문 때(7일 이내) 보내며, 끝내 오지 않으면 그 전까지 확인된 활동까지만 반영됩니다.</li>
            <li><b>종료 확인</b>은 같은 브라우저가 다시 와서 앞 방문이 끝난 것이 확인된 방문, <b>종료 미확인</b>은 다시 오지 않아 끝난 시점을 모르는 방문입니다(대부분 이미 떠난 방문이며 &lsquo;지금 이용 중&rsquo;이 아님).</li>
            <li>화면 이동은 같은 탭에서 다음 화면을 연 횟수입니다. 새 탭으로 연 링크는 이동으로 세지 않고, 개인별 경로·주소·검색어는 저장하지 않습니다(일별 합계만).</li>
            <li>방문 시작은 {flow.startSince ?? "-"}부터, 체류·이탈은 {flow.since ?? "-"}부터, 화면 이동은 {transitions.since ?? "-"}부터 집계되며 그 전은 미측정입니다.</li>
          </ul>
        }
      >
        {flow.startCoverage === "none" && flow.coverage === "none" ? (
          <Note>미측정 기간입니다.</Note>
        ) : (
          <>
            <KpiGrid>
              <Kpi label="평균 체류 시간(추정)" value={formatSeconds(meanDuration(flow))} note={`체류 집계 방문 ${fmt(flowSessions)}회`} />
              <Kpi label="체류 시간 중앙값" value={medianBucket(flow.duration) ? DURATION_LABELS[medianBucket(flow.duration)!] : "-"} note="정확한 값 대신 구간" />
              <Kpi label="한 화면만 보고 종료" value={<RateValue rate={rateOf(flow.pages["1"], flowSessions)} />} note={`${fmt(flow.pages["1"])}회 / ${fmt(flowSessions)}회`} help={<p>화면을 하나만 보고 끝난 방문 ÷ 체류·이탈을 집계한 방문입니다. 표본이 {MIN_RATE_SAMPLE}회 미만이면 비율을 계산하지 않습니다.</p>} />
              <Kpi label="종료 미확인 방문" value={<Count value={flow.coverage === "none" ? null : flow.open} unit="회" />} note={`종료 확인 ${fmt(flow.closed)}회`} />
            </KpiGrid>
            {flow.issues.length > 0 && (
              <Note tone="warning">
                <b className="font-semibold">데이터 불일치 — 아래 분포는 보정 없이 그대로 믿기 어렵습니다.</b> {flow.issues.join(" · ")} (보고 누락·중복으로 생길 수 있으며 원시 값은 Excel/CSV에 그대로 있습니다.)
              </Note>
            )}
          </>
        )}
        <Group
          id="stats-transitions"
          title="화면 간 이동 흐름"
          note={transitionsMeasured ? `화면별로 다음에 연 화면과 방문 종료의 비율 · ${transitions.since}부터 · 이동 ${fmt(transitions.steps)}회` : undefined}
          help={<p>비율의 분모는 그 화면에서의 &lsquo;다음 행동&rsquo;(다른 화면으로 이동 + 방문 종료)입니다. 다음 행동이 {MIN_RATE_SAMPLE}회 미만인 화면은 비율 대신 횟수만 보여 줍니다. 색은 화면마다 고정입니다.</p>}
        >
          {!transitionsMeasured ? (
            <Note>미측정: 화면 이동은 {transitions.since ?? "이 기능 배포일"}부터 집계합니다. 이 기간은 그 전입니다.</Note>
          ) : transitions.screens.length === 0 ? (
            <Note>기록 없음: 이 기간에 집계된 화면 이동이 없습니다.</Note>
          ) : (
            <>
              <FlowRows screens={transitions.screens.slice(0, 6)} />
              <Reveal label="모든 화면의 이동 표 보기">
                <div tabIndex={0} className="overflow-x-auto rounded focus-visible:outline-2 focus-visible:outline-primary">
                  <table className="w-full whitespace-nowrap text-xs tabular-nums">
                    <thead className="text-muted-foreground">
                      <tr>
                        <th className="py-1.5 pr-3 text-left font-medium">화면</th>
                        <th className="py-1.5 pr-3 text-right font-medium">방문 시작</th>
                        <th className="py-1.5 pr-3 text-right font-medium">다른 화면에서 유입</th>
                        <th className="py-1.5 pr-3 text-right font-medium">종료 비율</th>
                        <th className="py-1.5 text-left font-medium">다음 화면(상위 5)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {transitions.screens.map((s) => {
                        const base = s.outbound + s.exits;
                        const enough = base >= MIN_RATE_SAMPLE;
                        return (
                          <tr key={s.kind} className="border-t border-border align-top text-foreground">
                            <th className="py-1.5 pr-3 text-left font-normal">{PAGE_KIND_LABELS[s.kind]}</th>
                            <td className="py-1.5 pr-3 text-right">{fmt(s.entries)}</td>
                            <td className="py-1.5 pr-3 text-right">{fmt(s.inbound)}</td>
                            <td className="py-1.5 pr-3 text-right">{base === 0 ? "-" : enough ? percent(s.exitRate ?? 0, 1) : <span className="text-muted-foreground">표본 부족({fmt(s.exits)}/{fmt(base)})</span>}</td>
                            <td className="py-1.5 text-muted-foreground">{s.next.length === 0 ? "-" : s.next.map((n) => `${PAGE_KIND_LABELS[n.to]} ${enough ? percent(n.share, 1) : ""} (${fmt(n.count)})`).join(" · ")}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </Reveal>
            </>
          )}
        </Group>
        {flow.coverage !== "none" && (
          <div className="grid gap-6 md:grid-cols-2">
            <Group title="첫 화면" note="방문을 시작한 화면 · 상위 8개">
              <BarList
                total={Object.values(flow.firstPage).reduce<number>((a, v) => a + (v ?? 0), 0)}
                rows={Object.entries(flow.firstPage).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0)).slice(0, 8).map(([kind, n]) => ({ label: PAGE_KIND_LABELS[kind as PageKind] ?? kind, value: n ?? 0 }))}
              />
            </Group>
            <Group title="마지막 화면(추정)" note="그 화면에서 끝난 방문 ÷ 체류·이탈 집계 방문" help={<p>함께 표시한 조회 수는 같은 기간 그 화면이 열린 횟수(원시 집계)로, 방문 수와 단위가 달라 비율로 나누지 않습니다.</p>}>
              <BarList
                total={flowSessions}
                rows={Object.entries(flow.exitPage).filter(([, n]) => (n ?? 0) > 0).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0)).slice(0, 8).map(([kind, n]) => ({ label: PAGE_KIND_LABELS[kind as PageKind] ?? kind, value: n ?? 0, note: `조회 ${fmt(flow.pageViewsSinceFlow[kind as PageKind] ?? 0)}회` }))}
              />
            </Group>
          </div>
        )}
        {flow.coverage !== "none" && (
          <Reveal label="체류 시간 분포·시간대·기기별 이탈 보기">
            <div className="grid gap-6 md:grid-cols-2">
              <GroupedBarChart title="시간대별 방문 시작·추정 종료 (KST)" unit="회" labels={HOUR_LABELS} tickEvery={3} series={[{ label: "방문 시작", values: flow.startHour, tone: 1 }, { label: "추정 종료(마지막 활동)", values: flow.endHour, tone: 2 }]} />
              <GroupedBarChart title="요일별 방문 시작·추정 종료" unit="회" labels={DOW_LABELS} series={[{ label: "방문 시작", values: flow.startDow, tone: 1 }, { label: "추정 종료", values: flow.endDow, tone: 2 }]} />
            </div>
            <div className="grid gap-6 md:grid-cols-3">
              <div className="flex flex-col gap-2">
                <p className="text-xs font-semibold text-foreground">체류 시간(추정)</p>
                <BarList rows={DURATION_BUCKETS.map((b) => ({ label: DURATION_LABELS[b], value: flow.duration[b] }))} />
              </div>
              <div className="flex flex-col gap-2">
                <p className="text-xs font-semibold text-foreground">방문당 본 화면 수</p>
                <BarList rows={PAGES_BUCKETS.map((b) => ({ label: PAGES_LABELS[b], value: flow.pages[b] }))} />
              </div>
              <div className="flex flex-col gap-2">
                <p className="text-xs font-semibold text-foreground">첫 화면 → 마지막 화면 (상위 8)</p>
                <BarList rows={flow.paths.slice(0, 8).map((p) => ({ label: p.first === p.last ? `${PAGE_KIND_LABELS[p.first]} (이동 없이)` : `${PAGE_KIND_LABELS[p.first]} → ${PAGE_KIND_LABELS[p.last]}`, value: p.sessions }))} />
              </div>
            </div>
            <div className="grid gap-6 md:grid-cols-2">
              <div tabIndex={0} className="overflow-x-auto rounded focus-visible:outline-2 focus-visible:outline-primary">
                <table className="w-full min-w-[320px] whitespace-nowrap text-right text-xs tabular-nums">
                  <caption className="mb-1 text-left text-xs font-semibold text-foreground">기기별 체류 시간(추정)</caption>
                  <thead className="text-muted-foreground">
                    <tr>
                      <th className="py-1 pr-2 text-left font-medium">기기</th>
                      <th className="py-1 pr-2 font-medium">방문</th>
                      <th className="py-1 pr-2 font-medium">평균 체류</th>
                      <th className="py-1 font-medium">10초 미만</th>
                    </tr>
                  </thead>
                  <tbody>
                    {DEVICE_KINDS.map((d) => (
                      <tr key={d} className="border-t border-border text-foreground">
                        <td className="py-1 pr-2 text-left">{DEVICE_LABELS[d]}</td>
                        <td className="py-1 pr-2">{fmt(flow.flowSessions[d])}</td>
                        <td className="py-1 pr-2">{formatSeconds(meanDuration(flow, d))}</td>
                        <td className="py-1">
                          <RateValue rate={rateOf(flow.durationByDevice[d].lt10s, flow.flowSessions[d])} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div tabIndex={0} className="overflow-x-auto rounded focus-visible:outline-2 focus-visible:outline-primary">
                <table className="w-full min-w-[360px] whitespace-nowrap text-right text-xs tabular-nums">
                  <caption className="mb-1 text-left text-xs font-semibold text-foreground">기기별 마지막 화면</caption>
                  <thead className="text-muted-foreground">
                    <tr>
                      <th className="py-1 pr-2 text-left font-medium">마지막 화면</th>
                      {DEVICE_KINDS.map((d) => (
                        <th key={d} className="py-1 pr-2 font-medium">
                          {DEVICE_LABELS[d]}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {Object.keys(flow.exitPage)
                      .filter((k) => (flow.exitPage[k as PageKind] ?? 0) > 0)
                      .map((k) => (
                        <tr key={k} className="border-t border-border text-foreground">
                          <td className="py-1 pr-2 text-left">{PAGE_KIND_LABELS[k as PageKind] ?? k}</td>
                          {DEVICE_KINDS.map((d) => (
                            <td key={d} className="py-1 pr-2">
                              {fmt(flow.exitByDevice[d][k as PageKind] ?? 0)}
                            </td>
                          ))}
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          </Reveal>
        )}
      </Area>

      {/* ---------------- 4. 검색·미충족 수요 ---------------- */}
      <Area
        {...area("stats-search")}
        summary="무엇을 찾고, 어떤 검색이 결과 없이 끝났는지입니다. 검색 글은 저장하지 않고 정한 낱말(물품·브랜드·색상)만 셉니다."
        help={
          <ul>
            <li>검색 글은 저장하지 않고, 정한 낱말만 집계합니다. 낱말이 없는 검색은 내용 없이 횟수만 셉니다(기타 검색, 내용 미저장).</li>
            <li>3회 이상 검색된 낱말만 표시하며, 낱말 합계는 90일까지만 보관합니다. 결과 0건은 좁힘 필터 없이 찾은 검색 중 결과가 없었던 수입니다.</li>
            <li>검색 이용은 첫 페이지 결과를 볼 때 한 번 셉니다. 키워드 검색은 {KEYWORD_BASIS_CHANGED_AT.replace("T", " ")}부터 게시판·검색 화면의 검색도 셉니다(그 전은 API 검색만, 전후 직접 비교 금지).</li>
            <li>검색 이용(키워드·AI·이미지)과 검색 낱말 집계(통합·게시판별)는 수집 시작일과 중복 제거 기준이 달라 합계가 서로 일치하지 않을 수 있습니다.</li>
          </ul>
        }
      >
        <KpiGrid columns="lg:grid-cols-5">
          <Kpi label="검색 이용" value={<Count value={searchTotal} unit="회" />} delta={<DeltaNote delta={compare(searchTotal, sum(pt?.searchKeyword ?? null, pt?.searchSemantic ?? null, pt?.searchImage ?? null), ["searchKeyword", "searchSemantic", "searchImage"])} basis={basis} />} note={notes(partial("searchKeyword", "searchSemantic", "searchImage"), "키워드·AI·이미지 합계")} />
          <Kpi label="결과 없는 검색" value={<RateValue rate={zeroRate} />} note={demandMeasured ? notes(demandPartial, `${fmt(demand.zero)}회 / 낱말 집계 검색 ${fmt(demand.searches)}회`) : "검색 낱말 집계 전"} help={<p>좁힘 필터(캠퍼스·기간 등) 없이 찾았는데 결과가 0건이었던 비율입니다. 통합 검색과 두 게시판 검색을 합친 값입니다.</p>} />
          <Kpi
            label="검색 후 상세 열람"
            value={<RateValue rate={rateOf(transitionsMeasured ? searchToPost : null, transitionsMeasured ? searchNext : null)} />}
            note={notes(transitionsPartial, "검색 화면 → 게시글 상세로 바로 이동")}
            help={<p>검색 화면에서 다음으로 게시글 상세를 연 비율(화면 이동 집계)입니다. 상세를 열어 본 것이지 <b>물건을 찾았다는 뜻은 아닙니다</b>. 게시판 안의 검색은 포함하지 않습니다.</p>}
          />
          <Kpi
            label="검색 성공 (30분 내 상세)"
            value={<RateValue rate={rateOf(searchSuccessMeasured ? searchSuccess.detail : null, searchSuccessMeasured ? searchSuccess.searches : null)} />}
            note={searchSuccessMeasured ? notes(searchSuccessPartial, `${fmt(searchSuccess.detail)}회 / 검색 화면 ${fmt(searchSuccess.searches)}회`) : "수집 전 기간"}
            help={
              <p>
                검색 화면을 연 뒤 <b>같은 탭에서 30분 안에</b> 게시글 상세를 하나 이상 연 비율입니다(검색 화면 1회에 최대 1번). 바로 다음 화면이 아니어도 셉니다. 게시판 안의 검색과 대부분의 새 탭 상세는 들어가지 않습니다(탭 복제처럼 브라우저가 탭 정보를 복사하면 같은 검색이 두 번 셀 수 있어 드물게 비율이 높게 나옵니다). 상세를 연 것이지 물건을 찾았다는 뜻은 아닙니다.
                {searchSuccess.since ? ` ${searchSuccess.since}부터 집계합니다.` : " 이 기능 배포일부터 집계합니다."}
              </p>
            }
          />
          <Kpi label="정한 낱말이 없는 검색" value={<Count value={demandMeasured ? demand.other : null} unit="회" />} note={notes(demandPartial, "내용은 저장하지 않음")} />
        </KpiGrid>
        {!demandMeasured ? (
          <Note>미측정: 검색 낱말은 {search.since ?? "이 기능 배포일"}부터 집계합니다. 이 기간은 그 전입니다.</Note>
        ) : (
          <>
            <Group
              title="검색 경로별"
              note={`${search.since}부터 측정${search.termsFrom ? ` · 낱말 합계는 ${search.termsFrom}부터` : ""}`}
              help={<p><b>통합 검색</b>은 합계가 아니라 검색 화면에서 분실물·습득물을 함께 찾은 검색입니다. 분실물·습득물 게시판 안에서 한 검색은 각 게시판 검색으로 셉니다. 세 경로를 더한 값이 낱말 집계 검색 수입니다.</p>}
            >
              <div tabIndex={0} className="overflow-x-auto rounded focus-visible:outline-2 focus-visible:outline-primary">
                <table className="w-full min-w-[480px] whitespace-nowrap text-xs tabular-nums">
                  <thead className="text-muted-foreground">
                    <tr>
                      <th className="py-1.5 pr-3 text-left font-medium">검색 경로</th>
                      <th className="py-1.5 pr-3 text-right font-medium">검색 수</th>
                      <th className="py-1.5 pr-3 text-right font-medium">결과 0건</th>
                      <th className="py-1.5 pr-3 text-right font-medium">0건 비율</th>
                      <th className="py-1.5 text-right font-medium">기타 검색(내용 미저장)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {search.boards.map((b) => (
                      <tr key={b.board} className="border-t border-border text-foreground">
                        <th className="py-1.5 pr-3 text-left font-normal">{SEARCH_BOARD_LABELS[b.board]}</th>
                        <td className="py-1.5 pr-3 text-right">{fmt(b.searches)}</td>
                        <td className="py-1.5 pr-3 text-right">{fmt(b.zero)}</td>
                        <td className="py-1.5 pr-3 text-right"><RateValue rate={rateOf(b.zero, b.searches)} digits={1} /></td>
                        <td className="py-1.5 text-right">
                          {fmt(b.other)}
                          {b.other ? <span className="text-muted-foreground"> (0건 {fmt(b.otherZero)})</span> : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-border font-medium text-foreground">
                      <th className="py-1.5 pr-3 text-left">세 경로 합계</th>
                      <td className="py-1.5 pr-3 text-right">{fmt(demand.searches)}</td>
                      <td className="py-1.5 pr-3 text-right">{fmt(demand.zero)}</td>
                      <td className="py-1.5 pr-3 text-right"><RateValue rate={zeroRate} digits={1} /></td>
                      <td className="py-1.5 text-right">{fmt(demand.other)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </Group>
            <div className="grid gap-6 md:grid-cols-2">
              <Group title="많이 찾은 낱말" note={`상위 10개 · 3회 미만이라 숨긴 낱말 ${fmt(search.hidden)}개`}>
                <RankList rows={search.terms.slice(0, 10).map((t) => ({ key: `${t.board}.${t.term}`, label: t.term, sub: SEARCH_BOARD_SHORT[t.board], value: t.searches }))} empty="3회 이상 검색된 낱말이 아직 없습니다." />
              </Group>
              <Group title="결과 없이 끝난 낱말 (미충족 수요)" note="결과 0건이 3회 이상인 낱말 · 등록 유도나 안내가 필요한 물품">
                <RankList tone="bg-chart-2" rows={search.unmet.slice(0, 10).map((t) => ({ key: `${t.board}.${t.term}`, label: t.term, sub: SEARCH_BOARD_SHORT[t.board], value: t.zero, extra: t.exact >= MIN_RATE_SAMPLE && t.zeroRate !== null ? `0건 ${percent(t.zeroRate)}` : `낱말만 검색 ${fmt(t.exact)}회 중` }))} empty="결과 0건이 3회 이상인 낱말이 아직 없습니다." />
              </Group>
            </div>
          </>
        )}
        <div className="grid gap-6 md:grid-cols-2">
          <Group title="검색 방식">
            {cov.searchKeyword === "none" ? <p className="text-xs text-muted-foreground">미측정 기간입니다.</p> : <BarList rows={[{ label: "키워드 검색", value: totals.searchKeyword ?? 0 }, { label: "자연어(AI) 검색", value: totals.searchSemantic ?? 0 }, { label: "이미지 검색", value: totals.searchImage ?? 0 }]} />}
          </Group>
          <Group title="검색한 사람의 로그인 여부" note="관리자 검색은 어느 쪽에도 넣지 않습니다.">
            {cov.searchAnon === "none" ? (
              <p className="text-xs text-muted-foreground">미측정 기간입니다({sinceLabel("visit")}부터 집계).</p>
            ) : (
              <BarList rows={[{ label: "비로그인", value: totals.searchAnon ?? 0 }, { label: "로그인", value: totals.searchMember ?? 0 }, ...(unsplit ? [{ label: `구분 집계 전(${sinceLabel("visit")} 이전)`, value: unsplit }] : [])]} />
            )}
          </Group>
        </div>
        {demandMeasured && (search.terms.length > 0 || search.unmet.length > 0) && (
          <Reveal label="낱말 표 전체 보기">
            {(
              [
                ["많이 검색된 낱말", search.terms],
                ["미충족 수요: 결과 0건이 많은 낱말", search.unmet],
              ] as const
            ).map(([caption, rows]) =>
              rows.length ? (
                <div key={caption} tabIndex={0} className="overflow-x-auto rounded focus-visible:outline-2 focus-visible:outline-primary">
                  <table className="w-full whitespace-nowrap text-xs tabular-nums">
                    <caption className="mb-1 text-left text-xs font-semibold text-foreground">{caption}</caption>
                    <thead className="text-muted-foreground">
                      <tr>
                        <th className="py-1.5 pr-3 text-left font-medium">검색 낱말</th>
                        <th className="py-1.5 pr-3 text-left font-medium">검색 경로</th>
                        <th className="py-1.5 pr-3 text-right font-medium">검색 수</th>
                        <th className="py-1.5 pr-3 text-right font-medium">결과 0건</th>
                        <th className="py-1.5 text-right font-medium">0건 비율</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((t) => (
                        <tr key={`${t.board}.${t.term}`} className="border-t border-border text-foreground">
                          <th className="py-1.5 pr-3 text-left font-normal">{t.term}</th>
                          <td className="py-1.5 pr-3">{SEARCH_BOARD_LABELS[t.board]}</td>
                          <td className="py-1.5 pr-3 text-right">{fmt(t.searches)}</td>
                          <td className="py-1.5 pr-3 text-right">{fmt(t.zero)}</td>
                          <td className="py-1.5 text-right"><RateValue rate={rateOf(t.zero, t.exact)} digits={1} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null,
            )}
          </Reveal>
        )}
        <ZeroResultView report={extras.zeroResult} from={report.range.from} />
      </Area>

      {/* ---------------- 5. 게시글 등록·전환 ---------------- */}
      <Area
        {...area("stats-posting")}
        summary="게시글이 얼마나 등록됐고, 작성 화면에 들어온 사람이 어디서 멈췄는지입니다."
        help={
          <ul>
            <li>게시글 등록 수는 일반 사용자가 등록한 글입니다(작성 당시 역할 기준, 관리자 글 제외).</li>
            <li>등록 전환은 진입일(KST) 기준으로, 같은 탭·게시판에서 24시간 안의 작성 시도를 한 번 셉니다. 새로고침·로그인 뒤 돌아온 것은 새 진입이 아닙니다. 작성 내용·사진·계정 식별자는 수집하지 않습니다.</li>
            <li><b>로그인 시작·성공</b>은 비로그인으로 작성하다 등록을 누른 뒤 로그인하러 간 경우만 셉니다. 헤더에서 먼저 로그인하거나 로그인한 상태로 작성을 시작하면 &lsquo;로그인 상태로 작성 시작&rsquo;입니다.</li>
            <li>로그인 성공은 로그인 뒤 작성 화면으로 돌아와 초안이 복원될 때 셉니다. 관리자나 테스트 모드 계정으로 로그인하면 로그인 성공·완료에 넣지 않고 &lsquo;집계 제외 계정으로 로그인&rsquo;으로 따로 셉니다(2026-12-15부터). 그 전에는 따로 세지 않아, 테스트 계정으로 시험하면 로그인 성공이 0건으로 남았습니다.</li>
            <li>완료는 서버의 게시글 생성 성공이며 사진 업로드 성공률과는 다릅니다. 통계 제외 브라우저·네트워크 오류·보관 제한으로 일부가 빠질 수 있습니다.</li>
          </ul>
        }
      >
        <KpiGrid>
          <Kpi label="분실물 등록" value={<Count value={totals.lost} unit="건" />} delta={<DeltaNote delta={compare(totals.lost, pt?.lost, ["lost"])} basis={basis} unit="건" />} note={partial("lost")} />
          <Kpi label="습득물 등록" value={<Count value={totals.found} unit="건" />} delta={<DeltaNote delta={compare(totals.found, pt?.found, ["found"])} basis={basis} unit="건" />} note={partial("found")} />
          <Kpi label="작성 진입 → 등록 완료" value={<RateValue rate={rateOf(funnelMeasured ? guestDone : null, funnelMeasured ? guestEnter : null)} />} note={funnelMeasured ? `비로그인 시작 ${fmt(guestEnter)}건 중 ${fmt(guestDone)}건` : "등록 전환 집계 전"} />
          <Kpi label="로그인 요청 → 로그인 성공" value={<RateValue rate={rateOf(funnelMeasured ? loginOk : null, funnelMeasured ? Math.max(0, loginAsked) : null)} />} note={funnelMeasured ? `${fmt(loginOk)}건 / ${fmt(Math.max(0, loginAsked))}건${funnelExcluded ? ` · 집계 제외 ${fmt(funnelExcluded)}건 뺌` : ""}` : "등록 전환 집계 전"} />
        </KpiGrid>
        {trend && <StackedBarChart title="게시글 등록" unit="건" labels={labels} coverage={report.coverage.lost} inProgress={inProgress} series={[{ label: "분실물", values: core.lost, tone: 1 }, { label: "습득물", values: core.found, tone: 2 }]} />}
        <Group id="stats-funnel" title="등록 전환 퍼널" note={funnelMeasured ? `작성 화면 진입을 100%로 본 단계별 남은 비율 · ${data.funnelSince}부터 측정` : "이 환경에서는 아직 등록 전환을 집계하지 않았습니다."}>
          {cohortOpen && funnelMeasured && <Note>최근 24시간 안에 시작한 작성은 아직 진행 중이라 뒤 단계 수치가 더 늘 수 있습니다.</Note>}
          {/* before the first login_excluded record, excluded sign-ins still count as 중단 at 로그인 성공 */}
          {funnelMeasured && (excludedSince === null || excludedSince > report.range.from) && (
            <Note>관리자·테스트 모드 계정 로그인은 {excludedSince ?? "이 기능 배포 뒤 첫 기록"}부터 따로 셉니다. 그 전에는 로그인 성공 단계의 중단에 섞여 있습니다.</Note>
          )}
          <div className="grid gap-x-10 gap-y-8 md:grid-cols-2">
            {funnel.map((column) => (
              <FunnelChart key={`${column.board}.${column.cohort}`} column={column} measured={funnelMeasured} />
            ))}
          </div>
          {funnelMeasured && (
            <Reveal label="퍼널 표로 보기">
              <div tabIndex={0} className="overflow-x-auto rounded focus-visible:outline-2 focus-visible:outline-primary">
                <table className="w-full whitespace-nowrap text-xs tabular-nums">
                  <thead className="text-muted-foreground">
                    <tr>
                      <th className="py-1.5 pr-3 text-left font-medium">단계</th>
                      {funnel.map((c) => (
                        <th key={`${c.board}.${c.cohort}`} className="py-1.5 pr-3 text-right font-medium">
                          {c.board === "lost" ? "분실" : "습득"}·{c.cohort === "guest" ? "비로그인" : "로그인"}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {funnel[0].stages.map((s) => s.step).map((step) => (
                      <tr key={step} className="border-t border-border text-foreground">
                        <th className="py-1.5 pr-3 text-left font-normal">{FUNNEL_STEP_LABELS[step]}</th>
                        {funnel.map((c) => {
                          const stage = c.stages.find((x) => x.step === step);
                          return (
                            <td key={`${c.board}.${c.cohort}`} className="py-1.5 pr-3 text-right">
                              {stage ? fmt(stage.count) : <span className="text-muted-foreground">해당 없음</span>}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                    <tr className="border-t border-border text-muted-foreground">
                      <th className="py-1.5 pr-3 text-left font-normal">집계 제외 계정으로 로그인</th>
                      {funnel.map((c) => (
                        <td key={`${c.board}.${c.cohort}`} className="py-1.5 pr-3 text-right">
                          {c.cohort === "guest" ? fmt(c.excluded) : "해당 없음"}
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </div>
            </Reveal>
          )}
        </Group>
        {extras.campus && (
          <Group title="캠퍼스별 등록" note="이 기간 일반 사용자가 등록한 글">
            {extras.campus.length ? <PairBars rows={extras.campus.map((c) => ({ key: c.campus, label: c.campus, a: c.lost, b: c.found }))} labels={["분실물", "습득물"]} /> : <p className="text-xs text-muted-foreground">이 기간에 등록된 글이 없습니다.</p>}
          </Group>
        )}
        {slots.categories}
      </Area>

      {/* ---------------- 6. 물품 반환·기관 운영 ---------------- */}
      <Area
        {...area("stats-returns")}
        summary="등록된 물건이 주인에게 돌아가는 과정과 기관 운영 현황입니다."
        help={
          <ul>
            <li><b>작성자 완료 표시</b>: 작성자가 게시글을 &lsquo;찾음/완료&rsquo;로 바꾸고 되돌리지 않은 건수입니다. 실제 물품 반환을 확인한 수치가 아닙니다. 상태 변경 이력은 {sinceLabel("completed")}부터 있습니다.</li>
            <li><b>채팅에서 확인된 반환</b>: 채팅방에서 반환 완료를 기록하고 취소하지 않은 건수입니다. 채팅 밖에서 돌려준 경우는 들어가지 않습니다.</li>
            <li><b>반환 코호트</b>: 이 기간에 등록된 글이 완료 표시까지 간 비율과 걸린 시간입니다. 완료 표시 기준이므로 실제 반환율과 같지 않습니다.</li>
          </ul>
        }
      >
        <KpiGrid columns="lg:grid-cols-5">
          <Kpi label="작성자 완료 표시" value={<Count value={totals.completed} unit="건" />} delta={<DeltaNote delta={compare(totals.completed, pt?.completed, ["completed"])} basis={basis} unit="건" />} note={partial("completed")} />
          <Kpi label="채팅에서 확인된 반환" value={<Count value={extras.returns} unit="건" />} />
          <Kpi label="신규 채팅방" value={<Count value={totals.chatRooms} unit="개" />} delta={<DeltaNote delta={compare(totals.chatRooms, pt?.chatRooms, ["chatRooms"])} basis={basis} />} note={partial("chatRooms")} />
          <Kpi label="채팅 메시지" value={<Count value={totals.messages} unit="개" />} note={partial("messages")} />
          <Kpi label="AI 추천 노출" value={<Count value={totals.recommend} unit="회" />} note={partial("recommend") ?? "게시글에 비슷한 글 추천을 보여 준 횟수"} />
        </KpiGrid>
        <Note>실제 반환(주인이 물건을 받은 것)은 확인하지 않습니다. 완료 표시는 작성자가 바꾼 상태이고, 채팅에서 확인된 반환은 채팅방에서 끝난 반환만 셉니다.</Note>
        <ReturnCohortView cohorts={data.cohorts} historySince={sinceLabel("completed")} />
        <StatusCheckView report={data.statusChecks} />
        <div className="grid gap-6 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          {/* An all-zero trend says nothing the 0건 tile above doesn't already say. */}
          {trend && (totals.completed ?? 0) > 0 ? (
            <StackedBarChart title="작성자 완료 표시" unit="건" labels={labels} coverage={report.coverage.completed} inProgress={inProgress} series={[{ label: "분실물", values: report.completedByType.lost, tone: 1 }, { label: "습득물", values: report.completedByType.found, tone: 2 }]} />
          ) : (
            <div />
          )}
          <Group title="기관 운영" help={<p>기관 보관 습득물은 이 기간 등록된 습득물 중 기관이 보관 중인 글입니다. 담당자가 있는 기관은 지금 활성 담당자가 한 명 이상 있는 기관 수입니다(조회 기간과 무관).</p>}>
            <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 text-sm">
              <dt className="text-muted-foreground">기관 보관 습득물</dt>
              <dd className="text-right font-semibold tabular-nums text-foreground"><Count value={extras.custodyFound} unit="건" /></dd>
              <dt className="text-muted-foreground">담당자가 있는 기관(현재)</dt>
              <dd className="text-right font-semibold tabular-nums text-foreground"><Count value={extras.staffedInstitutions} unit="곳" /></dd>
            </dl>
            {extras.staffedInstitutions === 0 && <p className="text-xs text-muted-foreground">아직 담당자가 지정된 기관이 없습니다. 기관 관리에서 담당자를 지정하면 기관 접수·보관을 운영할 수 있습니다.</p>}
          </Group>
        </div>
        <ReturnRouteView report={extras.returnRoutes} until={report.range.until} showStaff={showAdminActivity} />
      </Area>

      {/* ---------------- 7. 서버 상태·운영 비용 ---------------- */}
      <Area
        {...area("stats-server")}
        summary="API 응답 시간·오류율과 저장 용량입니다."
        help={
          <ul>
            <li>시간 단위로 저장된 기록을 조회 기간(KST)만큼 합산합니다(최근 90일 보관). 서버 인스턴스마다 모아 기록하므로 인스턴스 종료 직전 값은 빠질 수 있습니다.</li>
            <li>p50/p95는 구간 상한값, 오류율은 5xx 응답 비율이며, 비고는 각 API 코드에서 확인한 역할입니다.</li>
            <li>저장 용량은 매일 새벽 정리 작업 때 기록하며 조회 기간과 관계없습니다. 60%부터 주의, 70%에서 유료 전환을 검토합니다(운영 문서 13장, 소유자 승인 사항). 막대는 80%부터 빨간색입니다. 추이는 최근 30일 기록(7일 이상)으로 하루 증가량과 70%까지 남은 일수를 계산합니다.</li>
            <li>함수 실행 시간(Active CPU)·콜드 스타트는 이 화면에서 수집하지 않습니다. 기준선은 Vercel 사용량 화면에서 기록하고, 지표가 생기면 이 영역에 추가합니다.</li>
          </ul>
        }
      >
        {api.note && <Note tone="warning">{api.note}</Note>}
        {api.coverage === "none" ? (
          <Note>이 기간은 미측정입니다.</Note>
        ) : (
          <KpiGrid columns="lg:grid-cols-6">
            <Kpi label="API 요청" value={<Count value={apiSummary.count} unit="회" />} />
            <Kpi label="오류율 (5xx)" value={apiSummary.errorRate === null ? "-" : `${(apiSummary.errorRate * 100).toFixed(1)}%`} note={`오류 ${fmt(apiSummary.errors)}건`} />
            <Kpi label="평균 응답" value={apiSummary.avgMs === null ? "-" : `${fmt(apiSummary.avgMs)}ms`} />
            <Kpi label="p95 응답" value={apiSummary.p95} note="구간 상한값" />
            <Kpi label="AI 추론 평균" value={embed.avgMs === null ? "-" : `${fmt(embed.avgMs)}ms`} note={`${fmt(embed.count)}건 · 모델 로딩 제외`} />
            <Kpi label="DB 왕복 평균" value={ping.avgMs === null ? "-" : `${fmt(ping.avgMs)}ms`} />
          </KpiGrid>
        )}
        <Group title="저장 용량 (Supabase Free 한도 기준)" note={report.capacity ? `${report.capacity.day} 기준` : undefined}>
          {report.capacity && capacity ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5" data-capacity="db">
                <Meter label="데이터베이스" used={report.capacity.dbMb} limit={FREE_LIMITS_MB.db} unit="MB" />
                <p className="text-xs text-muted-foreground">{outlookLine(capacity.db)}</p>
              </div>
              <div className="flex flex-col gap-1.5" data-capacity="storage">
                <Meter label="사진 저장소" used={report.capacity.storageMb} limit={FREE_LIMITS_MB.storage} unit="MB" />
                <p className="text-xs text-muted-foreground">{outlookLine(capacity.storage)}</p>
              </div>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">아직 기록이 없습니다(매일 새벽 정리 작업 때 기록).</p>
          )}
        </Group>
        <Group title="API별 응답 시간·오류율">
          <ApiStatsTable rows={apiTable} empty={api.coverage === "none" ? "이 기간은 미측정입니다." : "이 기간에는 기록이 없습니다."} />
          <Reveal label="AI 추론·DB 지연 보기">
            <InternalTimingTable rows={report.timings.filter((r) => isInternalRoute(r.route))} />
          </Reveal>
        </Group>
        <BotTrafficView report={extras.botTraffic} from={report.range.from} />
      </Area>

      {/* ---------------- 8. 상세 데이터·내보내기 ---------------- */}
      <Area {...area("stats-details")} summary={`위 그래프와 같은 값의 기간별 표(${UNIT_TEXT[unit]})와 Excel·CSV 내보내기입니다. 내보내기 파일도 같은 값입니다.`}>
        <Group title="내보내기 (Excel · CSV)">{slots.exportPanel}</Group>
        <Group title="기간별 표">
          <Reveal label="서비스 이용 표">
            <SeriesTable report={report} columns={METRICS.map((m) => ({ label: m.label, values: core[m.key] }))} />
          </Reveal>
          <Reveal label="방문 통계 표">
            <SeriesTable report={report} columns={[...VISIT_SERIES.filter((s) => showAdminActivity || s.key !== "internalPv").map((s) => ({ label: s.label, values: visit[s.key] })), { label: "페이지뷰 합계", values: pvAll }, { label: "방문 세션 합계", values: sessionsAll }]} />
          </Reveal>
          <Reveal label="화면별 페이지뷰 표">
            {report.breakdown.pages.length === 0 ? (
              <p className="text-xs text-muted-foreground">{cov.pvAnon === "none" ? "미측정 기간입니다." : "아직 기록이 없습니다."}</p>
            ) : (
              <table className="w-full max-w-md text-right text-xs tabular-nums">
                <thead className="text-muted-foreground">
                  <tr>
                    <th className="py-1 pr-2 text-left font-medium">화면</th>
                    <th className="py-1 pr-2 font-medium">비로그인</th>
                    <th className="py-1 font-medium">로그인</th>
                  </tr>
                </thead>
                <tbody>
                  {report.breakdown.pages.map((p) => (
                    <tr key={p.kind} className="border-t border-border text-foreground">
                      <td className="py-1 pr-2 text-left">{PAGE_KIND_LABELS[p.kind as PageKind] ?? p.kind}</td>
                      <td className="py-1 pr-2">{fmt(p.anon)}</td>
                      <td className="py-1">{fmt(p.member)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Reveal>
        </Group>
      </Area>
    </>
  );
}

function addDaysIso(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}
