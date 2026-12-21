import { StatsSectionNavigation } from "@/components/admin/StatsSectionNavigation";
import { AdminRoleFilters } from "@/components/admin/AdminRoleFilters";
import { prisma } from "@/lib/db/prisma";
import { AdminOperations } from "@/components/admin/AdminOperations";
import { AUDIENCE_NOTICE, loadAdminOperations } from "@/lib/metrics/operations";
import Link from "next/link";

import { requireAnyPermission } from "@/lib/auth/session";
import { can } from "@/lib/permissions/check";
import { redirect } from "next/navigation";
import { summarizePermissionComposition } from "@/lib/permissions/service";
import type { Granularity } from "@/lib/metrics/dashboard";
import { DATASETS, PERIOD_PRESETS, type PeriodPreset } from "@/lib/metrics/exportOptions";
import { kstDay } from "@/lib/metrics/record";
import { daysBetween, resolvePeriod, testDataNotice } from "@/lib/metrics/report";
import { StatsExportPanel } from "@/components/admin/StatsExportPanel";
import { StatsPeriodPicker } from "@/components/admin/StatsPeriodPicker";
import { UserStatsView } from "@/components/admin/UserStatsView";
import { loadUserReport } from "@/lib/metrics/userReport";
import { HourlyStatsView, type HourlyView } from "@/components/admin/HourlyStatsView";
import { HourlyExportButtons } from "@/components/admin/HourlyExportButtons";
import { isHourlyMetric, loadHourlyCells } from "@/lib/metrics/hourly";
import { addDays, describeDays, encodeDays, resolveSelection } from "@/lib/metrics/daySelection";
import { loadDayVisits, loadMultiDayVisits, resolveVisitDays } from "@/lib/metrics/dayVisits";
import { DayVisitsSection, DayVisitsView, MultiDayVisitsView } from "@/components/admin/DayVisitsView";
import { HourlyDayPopover } from "@/components/admin/HourlyDayPopover";
import { InflowView } from "@/components/admin/InflowView";
import { loadInflow } from "@/lib/metrics/inflow";
import { DevStatsView, TIMELINE_STEP, type DevOptions } from "@/components/admin/DevStatsView";
import { headers } from "next/headers";
import { isDeployEnv, loadDevDashboard } from "@/lib/devstats/dashboard";
import { isDevUnit, parseDevSelection } from "@/lib/devstats/stats";
import { PREVIEW_ALIAS } from "@/lib/devstats/vercelDeployment.mjs";
import { StatsOptOutToggle } from "@/components/admin/StatsOptOutToggle";
import { AdminActivityView, type DashboardOptions } from "@/components/admin/AdminActivityView";
import { CategoryStats } from "@/components/admin/CategoryStats";
import { BuildingStats } from "@/components/admin/BuildingStats";
import { ReturnSatisfactionStats } from "@/components/admin/ReturnSatisfactionStats";
import { loadSatisfactionReport } from "@/lib/metrics/returnSatisfaction";
import { isCategoryBasis, isCategoryScope } from "@/lib/metrics/categories";
import { isTimelineKind, loadAdminActivity } from "@/lib/metrics/adminActivity";
import { canViewAllAdminActivity } from "@/lib/admin/activityLog";
import { AlertIcon, ChevronRightIcon } from "@/components/icons";
import { OpsDashboardView } from "@/components/admin/dashboard/OpsDashboardView";
import { loadOpsDashboard } from "@/lib/metrics/opsDashboard";
import { SyntheticModeMenu } from "@/components/admin/SyntheticModeMenu";
import { assembleSynthetic } from "@/lib/metrics/synthetic/assemble";
import { isSyntheticAllowed } from "@/lib/metrics/synthetic/guard";
import { countLegacySynthetic } from "@/lib/metrics/synthetic/legacy";
import { currentSyntheticScenario } from "@/lib/metrics/synthetic/mode";
import { SYNTHETIC_SCENARIOS, SYNTHETIC_SPECS } from "@/lib/metrics/synthetic/windows";

// 운영 통계 (admin only). Read-only aggregates: no search text stored (only fixed vocabulary words are counted), no member
// names -- 활성 회원 are counted from HMAC'd daily marks. The 운영 tab is an
// analysis dashboard (components/admin/dashboard); its numbers come from the
// same loadReport() the Excel/CSV export uses, so the screen and the files
// always agree.
const UNIT_TEXT: Record<Granularity, string> = { day: "일별", week: "주별", month: "월별" };

export default async function AdminStatsPage({
  searchParams,
}: {
  searchParams: Promise<{ ar?: string; ao?: string; ac?: string; aa?: string; period?: string; from?: string; to?: string; tab?: string; m?: string; d?: string | string[]; a?: string; day?: string; k?: string; p?: string; hm?: string; dm?: string; vd?: string; dp?: string; df?: string; dt?: string; dd?: string | string[]; du?: string; da?: string; dn?: string; de?: string; cs?: string; cb?: string }>;
}) {
  // Each tab has its own permission; the 개발 통계 tab (deploy history) stays
  // with full administrators. A tab the viewer lacks is never rendered.
  const admin = await requireAnyPermission(["stats.operations", "stats.users", "stats.admins", "promotion.manage"]);
  const tabAccess = {
    ops: can(admin, "stats.operations"),
    users: can(admin, "stats.users"),
    admins: can(admin, "stats.admins"),
    promo: can(admin, "promotion.manage"),
    dev: Boolean(admin.isAdmin),
  };
  const params = await searchParams;
  if (tabAccess.promo && (params.tab === "promo" || ![tabAccess.ops, tabAccess.users, tabAccess.admins, tabAccess.dev].some(Boolean))) redirect("/admin/utm");
  const today = kstDay();
  const preset = (PERIOD_PRESETS.some((p) => p.key === params.period) ? params.period : params.p === "7" ? "week" : "month") as PeriodPreset;
  const asked = resolvePeriod({ preset, from: params.from, to: params.to }, today);
  // A bad custom range falls back to 이번 달, with the reason shown.
  const period = "error" in asked ? (resolvePeriod({ preset: "month" }, today) as Exclude<typeof asked, { error: string }>) : asked;
  const periodError = "error" in asked ? asked.error : null;
  const unit = period.range.unit;
  // (시간대 분석 is a section of 운영 통계; an old ?tab=hourly link opens 운영 통계)
  const asked_tab = params.tab === "users" || params.tab === "admins" || params.tab === "dev" ? params.tab : "ops";
  const firstAllowed = (["ops", "users", "admins", "dev"] as const).find((t) => tabAccess[t]) ?? "ops";
  const tab: "ops" | "users" | "admins" | "dev" = tabAccess[asked_tab] ? asked_tab : firstAllowed;
  // 시간대 분석: the calendar's days (`d`) and metric (`m`), kept across
  // period changes on 운영 통계
  const dParam = params.d === undefined ? null : [params.d].flat().join(",");
  const selection = resolveSelection(dParam, today);
  const selectedParam = encodeDays(selection.days);
  const metric: HourlyView = params.m === "all" ? "all" : isHourlyMetric(params.m) ? params.m : "pv";
  const hourlyQuery = new URLSearchParams({ d: selectedParam, m: metric }).toString();
  // 날짜별 방문 분석: its own days in `vd` (independent of 시간대 분석's
  // `d`), else the last day of the period; chosen days are kept when the
  // period changes
  const visitSelection = resolveVisitDays(params.vd, addDays(period.range.until, -1), today);
  const visitDays = visitSelection.days;
  const visitDaysParam = encodeDays(visitDays);
  const keepQuery = params.vd !== undefined ? `${hourlyQuery}&vd=${visitDaysParam}` : hourlyQuery;
  // 카테고리별 현황's scope / basis, kept when the period changes
  const categoryScope = isCategoryScope(params.cs) ? params.cs : "all";
  const categoryBasis = isCategoryBasis(params.cb) ? params.cb : "period";
  const opsKeep = `${keepQuery}&cs=${categoryScope}&cb=${categoryBasis}`;
  const periodQuery =
    period.selection.preset === "custom"
      ? `period=custom&from=${period.selection.from}&to=${period.selection.to}`
      : `period=${period.selection.preset}`;
  const tabClass = (active: boolean) =>
    `rounded-t-lg border-b-2 px-3 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
      active ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
    }`;

  const exportPanel = (
    <StatsExportPanel
      preset={period.selection.preset}
      from={period.selection.from}
      to={period.selection.to}
      periodLabel={period.label}
      days={selectedParam}
      daysLabel={selection.days.length ? `${selection.days.length}일: ${describeDays(selection.days)}` : "고른 날짜 없음"}
      visitDays={visitDaysParam}
      visitDaysLabel={visitDays.length ? `${visitDays.length}일: ${describeDays(visitDays)}` : "고른 날짜 없음"}
      allowedDatasets={DATASETS.filter((d) => (d.key === "users" ? tabAccess.users : tabAccess.ops)).map((d) => d.key)}
      canWorkbook={tabAccess.ops}
    />
  );

  const notice = testDataNotice();
  // 가상 통계 (Preview only, full administrators): the dashboard is drawn from generated numbers, nothing stored
  const syntheticOn = isSyntheticAllowed() && Boolean(admin.isAdmin);
  const scenario = syntheticOn && tab === "ops" ? await currentSyntheticScenario() : null;
  const legacyRows = syntheticOn ? await countLegacySynthetic().catch(() => 0) : 0;
  const header = (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <Link href="/admin" className="text-xs text-muted-foreground hover:text-foreground">
          ← 관리자
        </Link>
        <h1 className="text-xl font-semibold text-foreground">운영 통계</h1>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {tab === "admins"
            ? `${period.label} · 한국 시간 기준 · 조회 권한에 따라 관리자 활동을 표시합니다.`
            : tab === "dev"
              ? "서비스 개발·배포 이력: GitHub 커밋과 Vercel 배포(Production·Preview) · 한국 시간 기준 · 이용자 통계와는 별개입니다."
              : `${period.label} · ${UNIT_TEXT[unit]} 집계 · 한국 시간 기준(진행 중인 기간은 오늘 현재까지) · 개인정보와 검색 글은 수집하지 않고 정한 낱말만 집계합니다.`}
        </p>
      </div>
      {tab !== "ops" && <p role="note" className="text-xs text-muted-foreground">{AUDIENCE_NOTICE}</p>}
      {notice && (
        <p role="note" className="flex gap-2 rounded-card border border-warning/40 bg-warning/10 px-3 py-2 text-xs leading-relaxed text-foreground">
          <AlertIcon className="mt-0.5 size-4 shrink-0" />
          <span>{notice}</span>
        </p>
      )}
      {syntheticOn && (
        <SyntheticModeMenu
          current={scenario}
          choices={SYNTHETIC_SCENARIOS.map((value) => ({ value, label: SYNTHETIC_SPECS[value].label, description: SYNTHETIC_SPECS[value].description }))}
          legacy={legacyRows}
        />
      )}
      {scenario && (
        <p role="note" className="flex gap-2 rounded-card border border-warning/40 bg-warning/10 px-3 py-2 text-xs leading-relaxed text-foreground">
          <AlertIcon className="mt-0.5 size-4 shrink-0" />
          <span>가상 통계 · {SYNTHETIC_SPECS[scenario].label} — 합성 데이터이며 실제 이용 수치가 아닙니다.</span>
        </p>
      )}
      <nav className="flex flex-wrap gap-1 border-b border-border" aria-label="통계 종류">
        {tabAccess.ops && (
          <Link href={`/admin/stats?${periodQuery}`} aria-current={tab === "ops" ? "page" : undefined} className={tabClass(tab === "ops")}>
            일반 사용자 운영 통계
          </Link>
        )}
        {tabAccess.users && (
          <Link href={`/admin/stats?tab=users&${periodQuery}`} aria-current={tab === "users" ? "page" : undefined} className={tabClass(tab === "users")}>
            사용자 통계
          </Link>
        )}
        {tabAccess.admins && (
          <Link href={`/admin/stats?tab=admins&${periodQuery}`} aria-current={tab === "admins" ? "page" : undefined} className={tabClass(tab === "admins")}>
            관리자 활동
          </Link>
        )}
        {tabAccess.dev && (
          <Link href="/admin/stats?tab=dev" aria-current={tab === "dev" ? "page" : undefined} className={tabClass(tab === "dev")}>
            개발 통계
          </Link>
        )}
      </nav>
      {(tab === "ops" || tab === "users" || tab === "admins") && (
        <>
          <div className="flex flex-col gap-2">
            <StatsPeriodPicker
              active={period.selection.preset}
              from={period.selection.from ?? period.range.from}
              to={period.selection.to ?? today}
              today={today}
              openByDefault={period.selection.preset === "custom" || !!periodError}
              tab={tab}
              keep={tab === "ops" ? opsKeep : tab === "admins" ? new URLSearchParams(Object.fromEntries(["ar", "ao", "ac", "aa"].flatMap((k) => { const v = params[k as keyof typeof params]; return typeof v === "string" ? [[k, v]] : []; }))).toString() : undefined}
            />
            {periodError && (
              <p role="alert" className="text-xs text-destructive">
                {periodError} 최근 30일 기준으로 보여 줍니다.
              </p>
            )}
          </div>
          {/* 운영 통계 keeps its export in 상세 데이터·내보내기 */}
          {tab === "users" && <details className="group rounded-card border border-border bg-card">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-card px-4 py-3 text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
              운영·사용자 통계 내보내기 (Excel · CSV)
              <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
            </summary>
            <div className="border-t border-border px-4 py-3">{exportPanel}</div>
          </details>}
        </>
      )}
    </div>
  );

  if (tab === "admins") {
    // 관리자별 상세 기록: every admin's only for the viewers named in
    // ADMIN_ACTIVITY_VIEWER_IDS; any other admin sees only their own
    const all = canViewAllAdminActivity(admin); // 관리자 통계 조회 권한을 가진 계정에 한함
    const actorFilter = { role: params.ar === "service" || params.ar === "officer" ? params.ar : undefined, organizationId: /^\d+$/.test(params.ao ?? "") ? Number(params.ao) : undefined, campus: ["인문캠퍼스", "자연캠퍼스", "양쪽"].includes(params.ac ?? "") ? params.ac : undefined, actor: /^\d+$/.test(params.aa ?? "") ? Number(params.aa) : undefined };
    // timeline filter: admin (only for those viewers), KST day, kind
    // dashboard: period (7 / 30 days) and the metrics of its two switches
    const options: DashboardOptions = {
      period: daysBetween(period.range.from, period.range.until),
      hourMetric: params.hm === "login" ? "login" : "visit",
      dayMetric: params.dm === "visit" || params.dm === "login" ? params.dm : "task",
    };
    const filter = {
      admin: all && /^\d+$/.test(params.a ?? "") ? Number(params.a) : null,
      day: /^\d{4}-\d{2}-\d{2}$/.test(params.day ?? "") ? params.day! : null,
      kind: isTimelineKind(params.k) ? params.k : null,
      period: options.period,
    };
    const [activity, operations] = await Promise.all([loadAdminActivity({ viewer: admin.id, all, filter, range: period.range, actorFilter }), loadAdminOperations(period.range, admin.id, all, actorFilter)]);
    const [institutions, accounts] = await Promise.all([prisma.organization.findMany({ where: { managementCampus: { not: null } }, select: { id: true, name: true, managementCampus: true } }), prisma.user.findMany({ where: { OR: [{ isAdmin: true }, { adminPermissions: { some: {} } }, { id: { in: activity.admins?.map((a) => a.id) ?? [] } }] }, select: { id: true, nickname: true } })]);
    const composition = await summarizePermissionComposition();
    return (
      <StatsSectionNavigation key={tab}>
        {header}
        <p className="rounded-card border border-border bg-card p-3 text-xs text-muted-foreground">
          현재 권한 구성: 전체 관리자 {composition.admins}명 · {composition.rows.map((r) => `${r.label} ${r.count}명`).join(" · ")} (프리셋은 고정 역할이 아니라 현재 보유한 권한 조합으로 분류합니다)
        </p>
        <AdminRoleFilters filter={actorFilter} from={period.range.from} to={addDays(period.range.until, -1)} institutions={institutions} accounts={accounts} />
        <AdminOperations report={operations} label={period.label} all={all} />
        <AdminActivityView report={activity} viewer={admin.id} all={all} options={options} />
      </StatsSectionNavigation>
    );
  }

  if (tab === "dev") {
    // GitHub commits (cached, server only); a failure only affects this tab
    // dd (chosen days) / df..dt (any range) / dp (preset), in that order
    const parsed = parseDevSelection({ dp: params.dp, df: params.df, dt: params.dt, dd: params.dd === undefined ? undefined : [params.dd].flat().join(",") }, today);
    const options: DevOptions = {
      selection: parsed.selection,
      unit: isDevUnit(params.du) ? params.du : null,
      author: params.da && params.da.length <= 80 ? params.da : null,
      env: isDeployEnv(params.de) ? params.de : "all",
      limit: Math.min(2000, Math.max(TIMELINE_STEP, Math.floor(Number(params.dn) / TIMELINE_STEP) * TIMELINE_STEP || TIMELINE_STEP)),
    };
    // on a Preview deployment opened through the fixed Preview URL, that
    // URL's deployment is the one rendering this page
    const host = (await headers()).get("host");
    const deploymentId = process.env.VERCEL_DEPLOYMENT_ID;
    const self = process.env.VERCEL_ENV === "preview" && deploymentId ? { id: deploymentId, viaAlias: host === PREVIEW_ALIAS } : null;
    const dash = await loadDevDashboard({ selection: options.selection, unit: options.unit, author: options.author, today }, self);
    return (
      <StatsSectionNavigation key={tab}>
        {header}
        <DevStatsView dash={dash} options={options} today={today} selectionNotice={parsed.notice} />
      </StatsSectionNavigation>
    );
  }

  if (tab === "users") {
    const users = await loadUserReport(period.range);
    return (
      <StatsSectionNavigation key={tab}>
        {header}
        <UserStatsView report={users} />
      </StatsSectionNavigation>
    );
  }

  const synthetic = scenario ? assembleSynthetic(scenario, period.range, today, selection.days) : null;
  const [data, hourlyCells, dayVisits, multiDayVisits, inflow, satisfaction] = synthetic
    ? [synthetic.data, synthetic.hourly, null, null, null, synthetic.satisfaction]
    : await Promise.all([
        loadOpsDashboard(period.range, today),
        loadHourlyCells(selection.days),
        visitDays.length === 1 ? loadDayVisits(visitDays[0]) : null,
        visitDays.length > 1 ? loadMultiDayVisits(visitDays) : null,
        visitDays.length ? loadInflow(visitDays) : null,
        // 단계 5 N-7: totals only; a failure only leaves the section out
        loadSatisfactionReport().catch((error) => {
          console.error("Failed to load return satisfaction", error);
          return null;
        }),
      ]);

  return (
    <StatsSectionNavigation key={tab}>
      {header}
      <OpsDashboardView
        data={data}
        periodLabel={period.label}
        // admin page views·sign-ins·searches: the 관리자 활동 tab's boundary (its permission and 전체 보기)
        showAdminActivity={tabAccess.admins && canViewAllAdminActivity(admin)}
        slots={{
          optOut: <StatsOptOutToggle />,
          exportPanel: scenario ? <p className="text-xs text-muted-foreground">가상 통계에서는 내보내기를 제공하지 않습니다(실제 통계 모드에서 내려받으세요).</p> : exportPanel,
          dayVisits: (
            <DayVisitsSection
              controls={
                <div className="flex flex-col gap-2">
                  <HourlyDayPopover selected={visitDays} today={today} param="vd" />
                  {visitSelection.notice && (
                    <p role="alert" className="text-xs text-destructive">
                      {visitSelection.notice}
                    </p>
                  )}
                </div>
              }
            >
              {dayVisits && <DayVisitsView report={dayVisits} />}
              {multiDayVisits && <MultiDayVisitsView report={multiDayVisits} />}
              {inflow && <InflowView report={inflow} canPromote={tabAccess.promo} />}
              {scenario && <p className="text-xs text-muted-foreground">가상 통계에서는 날짜별 방문 상세와 유입 분석을 보이지 않습니다(실제 방문 기록이 필요).</p>}
              {!scenario && visitDays.length === 0 && <p className="text-xs text-muted-foreground">날짜 선택에서 날짜를 골라 주세요.</p>}
            </DayVisitsSection>
          ),
          hourly: (
            <HourlyStatsView
              cells={hourlyCells}
              metric={metric}
              today={today}
              notice={selection.notice}
              actions={<HourlyExportButtons preset={period.selection.preset} from={period.selection.from} to={period.selection.to} days={selectedParam} />}
            />
          ),
          categories: (
            <>
              <CategoryStats report={data.report.categories} scope={categoryScope} basis={categoryBasis} periodLabel={period.label} query={`${periodQuery}&${keepQuery}`} />
              <BuildingStats report={data.report.buildings} scope={categoryScope} basis={categoryBasis} periodLabel={period.label} />
              {satisfaction && <ReturnSatisfactionStats report={satisfaction} />}
            </>
          ),
        }}
      />
    </StatsSectionNavigation>
  );
}
