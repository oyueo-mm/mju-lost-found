import Link from "next/link";

import { requireAnyAdminPermission } from "@/lib/auth/session";
import { can, canAny } from "@/lib/permissions/check";
import { ITEM_PERMISSION_KEYS, PERMISSION_INFO } from "@/lib/permissions/definitions";
import { loadPermissionStates } from "@/lib/permissions/service";
import { prisma } from "@/lib/db/prisma";
import { ILLEGAL_SEXUAL_CONTENT_REASON } from "@/lib/report/schema";
import { listReportsForAdmin } from "@/lib/moderation/service";
import { getAppSettings } from "@/lib/settings/service";
import { listAdminActionProposalsForAdmin } from "@/lib/admin/proposals";
import { REPORT_STATUS_LABELS, REPORT_TARGET_TYPE_LABELS } from "@/lib/report/schema";
import { operatingSeason, visibleChecklist } from "@/lib/admin/season";
import { ShieldIcon } from "@/components/icons";
import { GoogleTestModeToggle } from "@/components/admin/GoogleTestModeToggle";

function formatDate(date: Date): string {
  return new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Seoul" }).format(date);
}

// Phase 17: "관리자 센터" landing -- a summary dashboard in front of the
// already-existing /admin/reports queue, exactly as this phase's own spec
// asks for ("실제 관리자 기능 전체를 구현하지 않는다... UI 구조만 만든다").
// Every number here is a real, already-possible query (report/user/post
// counts) -- none of it is mock data; this page adds no new mutation,
// permission check, or moderation action beyond what /admin/reports
// already does.
export default async function AdminDashboardPage() {
  // Any admin permission opens the center; every tile and query below is limited to what this account may use.
  const admin = await requireAnyAdminPermission();
  const myPermissions = admin.isAdmin ? null : (await loadPermissionStates([admin.id])).get(admin.id)?.permissions ?? [];

  const [
    pendingResult,
    suspendedCount,
    lostCount,
    foundCount,
    userCount,
    announcementCount,
    pendingFeedbackCount,
    pendingOrganizationRequestCount,
    organizationCount,
    appSettings,
    proposalsResult,
    externalAccessCount,
    urgentPendingCount,
    pendingRejoinCount,
  ] = await Promise.all([
    can(admin, "reports.view") ? listReportsForAdmin(admin, { status: "pending", page: 1, limit: 5 }) : Promise.resolve({ kind: "forbidden" as const }),
    can(admin, "users.sanction") ? prisma.user.count({ where: { isSuspended: true } }) : Promise.resolve(0),
    canAny(admin, ["posts.manage", "posts.delete"]) ? prisma.lostPost.count() : Promise.resolve(0),
    canAny(admin, ["posts.manage", "posts.delete"]) ? prisma.foundPost.count() : Promise.resolve(0),
    // Phase 28-1: real count backing the new "사용자 관리" entry point below
    // -- same "every number here is a real query, never mock data" rule
    // this page's own top comment already states.
    can(admin, "users.view") ? prisma.user.count() : Promise.resolve(0),
    // Phase M: same rule, for the new "공지사항" tile below.
    can(admin, "settings.manage") ? prisma.announcement.count() : Promise.resolve(0),
    // Phase 11-5: same rule, for the new "서비스 의견" tile below -- counts
    // only 접수(RECEIVED) status, matching "신고 대기" tile's own "지금 봐야
    // 할 것" framing.
    can(admin, "settings.manage") ? prisma.feedback.count({ where: { status: "RECEIVED" } }) : Promise.resolve(0),
    // Phase 12-3: same rule, for the new "단체 생성 신청" tile below --
    // counts only PENDING requests.
    can(admin, "institutions.manage") ? prisma.organizationCreationRequest.count({ where: { status: "PENDING" } }) : Promise.resolve(0),
    // Phase 12-6: same rule, for the new "단체 관리" tile below -- counts
    // every Organization regardless of status (ACTIVE+INACTIVE), matching
    // that tile's own "전체 단체를 관리한다" framing (unlike the pending-
    // request tile above, which intentionally counts only PENDING).
    can(admin, "institutions.manage") ? prisma.organization.count() : Promise.resolve(0),
    // Phase H-3: current Google 테스트 모드 상태, for GoogleTestModeToggle
    // below -- server-rendered so the admin always sees the real DB state
    // on load, never a stale/optimistic default.
    can(admin, "settings.manage") ? getAppSettings() : Promise.resolve({ googleTestModeEnabled: false, updatedByNickname: null, updatedAt: new Date(0) }),
    // Phase 관리자 승인제: same rule, for the new "관리자 조치 제안" tile
    // below -- counts only PENDING proposals, matching "신고 대기"/"서비스
    // 의견 (접수)" tiles' own "지금 봐야 할 것" framing.
    admin.isAdmin ? listAdminActionProposalsForAdmin(admin) : Promise.resolve({ kind: "forbidden" as const }),
    // External access Phase: currently approved external accounts, for the
    // "외부 관계자 승인" tile below.
    can(admin, "access.external") ? prisma.externalAccessGrant.count({ where: { status: "ACTIVE" } }) : Promise.resolve(0),
    // Legal pre-beta Phase: pending illegal-sexual-content reports, shown
    // first so they're handled before anything else.
    can(admin, "reports.view") ? prisma.report.count({ where: { status: "PENDING", reason: ILLEGAL_SEXUAL_CONTENT_REASON } }) : Promise.resolve(0),
    // 회원탈퇴: rejoin requests waiting for a decision.
    can(admin, "users.sanction") ? prisma.rejoinRequest.count({ where: { status: "PENDING" } }) : Promise.resolve(0),
  ]);

  // 단계 5 N-5: 개강·시험·종강 무렵에만, 이 계정이 열 수 있는 단계만
  const season = operatingSeason();
  const seasonSteps = season ? visibleChecklist(season, (keys) => canAny(admin, keys)) : [];

  const pending = pendingResult.kind === "ok" ? pendingResult.data : { items: [], total: 0 };
  const pendingProposalCount =
    proposalsResult.kind === "ok" ? proposalsResult.data.filter((p) => p.status === "pending").length : 0;

  type Tile = { key: string; href: string; label: string; count?: number; text?: string; tone?: "warn" | "danger" };
  const warn = (n: number) => (n > 0 ? ("warn" as const) : undefined);
  const todo: Tile[] = [];
  if (can(admin, "reports.view")) {
    todo.push({ key: "urgent", href: "/admin/reports?status=pending&urgent=1", label: "긴급 신고 (불법 성적 콘텐츠, 대기)", count: urgentPendingCount, tone: urgentPendingCount > 0 ? "danger" : undefined });
    todo.push({ key: "reports", href: "/admin/reports?status=pending", label: "신고 대기", count: pending.total, tone: warn(pending.total) });
  }
  if (can(admin, "settings.manage")) todo.push({ key: "feedback", href: "/admin/feedback?status=received", label: "서비스 의견 (접수)", count: pendingFeedbackCount, tone: warn(pendingFeedbackCount) });
  if (can(admin, "institutions.manage")) todo.push({ key: "org-requests", href: "/admin/organization-requests?status=pending", label: "단체 생성 신청 (대기)", count: pendingOrganizationRequestCount, tone: warn(pendingOrganizationRequestCount) });
  if (admin.isAdmin) todo.push({ key: "proposals", href: "/admin/proposals", label: "관리자 조치 제안 (대기)", count: pendingProposalCount, tone: warn(pendingProposalCount) });
  if (can(admin, "users.sanction")) todo.push({ key: "rejoin", href: "/admin/rejoin-requests", label: "재가입 요청 (대기)", count: pendingRejoinCount, tone: warn(pendingRejoinCount) });
  const todoTotal = todo.reduce((sum, t) => sum + (t.count ?? 0), 0);

  const operations: Tile[] = [];
  if (canAny(admin, ITEM_PERMISSION_KEYS)) operations.push({ key: "items", href: "/items", label: "기관 물품 현황", text: "접수·보관·인계·반환" });
  if (canAny(admin, ["stats.operations", "stats.users", "stats.admins"])) operations.push({ key: "stats", href: "/admin/stats", label: "운영 통계", text: "이용 현황·성능 보기" });
  if (can(admin, "promotion.manage")) operations.push({ key: "utm", href: "/admin/utm", label: "홍보 관리", text: "UTM 링크 생성" });
  if (can(admin, "settings.manage")) operations.push({ key: "announcements", href: "/admin/announcements", label: "공지사항", count: announcementCount });

  const people: Tile[] = [];
  if (can(admin, "users.view")) people.push({ key: "users", href: "/admin/users", label: "전체 사용자", count: userCount });
  if (can(admin, "users.sanction")) people.push({ key: "sanctions", href: "/admin/sanctions", label: "제재 사용자", count: suspendedCount });
  if (canAny(admin, ["posts.manage", "posts.delete"])) people.push({ key: "posts", href: "/admin/posts", label: "게시글", count: lostCount + foundCount });

  const setup: Tile[] = [];
  if (can(admin, "institutions.manage")) setup.push({ key: "orgs", href: "/admin/organizations", label: "단체 관리", count: organizationCount });
  if (can(admin, "access.external")) setup.push({ key: "external", href: "/admin/external-access", label: "외부 관계자 승인", count: externalAccessCount });

  const groups = [
    { key: "todo", title: "지금 처리할 일", tiles: todo },
    { key: "operations", title: "운영·홍보", tiles: operations },
    { key: "people", title: "사용자·게시글", tiles: people },
    { key: "setup", title: "단체·접근", tiles: setup },
  ];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-2">
        <ShieldIcon className="size-5 text-primary" />
        <h1 className="text-xl font-semibold text-foreground">관리자 센터</h1>
      </div>

      <p className="text-xs text-muted-foreground">
        {myPermissions === null ? "전체 관리자 · 모든 관리 기능을 사용할 수 있어요." : `내 관리 권한: ${myPermissions.map((k) => PERMISSION_INFO[k].label).join(" · ")}`}
      </p>

      {seasonSteps.length > 0 && season && (
        <section aria-labelledby="season-checklist" className="flex flex-col gap-2 rounded-card border border-border bg-card p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="season-checklist" className="text-sm font-semibold text-foreground">운영 시기 점검표 · {season.label}</h2>
            <span className="text-xs text-muted-foreground">해마다 비슷한 시기를 기준으로 한 대략적인 안내로, 실제 학사 일정과 다를 수 있어요.</span>
          </div>
          <ul className="flex flex-col gap-1.5 text-sm">
            {seasonSteps.map((step) => (
              <li key={step.text}>
                <Link href={step.href} className="inline-flex min-h-11 items-center text-foreground underline-offset-2 hover:underline">
                  {step.text}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* 관리자 센터 개편: 타일을 "지금 처리할 일 / 운영 현황 / 사용자·콘텐츠 / 단체·설정"으로
          묶고, 처리할 일이 있는 타일은 색과 "처리 필요" 표시로 먼저 보이게 한다. 권한 확인과 링크는
          그대로이며 새 조회는 없다. */}
      {groups.map((group) =>
        group.tiles.length === 0 ? null : (
          <section key={group.key} aria-labelledby={`admin-group-${group.key}`} className="flex flex-col gap-2.5" data-admin-group={group.key}>
            <h2 id={`admin-group-${group.key}`} className="text-sm font-semibold text-foreground">
              {group.title}
              {group.key === "todo" && todoTotal > 0 && <span className="ml-2 rounded-full bg-warning-muted px-2 py-0.5 text-xs font-medium text-warning">{todoTotal}건 처리 필요</span>}
            </h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {group.tiles.map((tile) => (
                <Link
                  key={tile.key}
                  href={tile.href}
                  className={`flex min-h-20 flex-col gap-1 rounded-card border bg-card p-4 transition-colors hover:border-foreground/30 focus-visible:outline-2 focus-visible:outline-primary ${tile.tone === "danger" ? "border-destructive" : "border-border"}`}
                >
                  <span className="text-xs break-keep text-muted-foreground">{tile.label}</span>
                  {tile.count !== undefined ? (
                    <span className={`text-2xl font-bold ${tile.tone === "danger" ? "text-destructive" : tile.tone === "warn" ? "text-warning" : "text-foreground"}`}>{tile.count}</span>
                  ) : (
                    <span className="text-sm font-semibold break-keep text-foreground">{tile.text}</span>
                  )}
                </Link>
              ))}
            </div>
          </section>
        ),
      )}

      {can(admin, "reports.view") && <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-foreground">최근 신고</h2>
          <Link href="/admin/reports" className="text-sm font-medium text-muted-foreground hover:text-foreground">
            전체 보기
          </Link>
        </div>
        {pending.items.length === 0 ? (
          <p className="rounded-card border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
            대기 중인 신고가 없어요.
          </p>
        ) : (
          <div className="overflow-hidden rounded-card border border-border bg-card">
            {pending.items.map((r) => (
              <Link
                key={r.id}
                href={`/admin/reports/${r.id}`}
                className="flex items-center justify-between gap-3 border-b border-border px-4 py-3 text-sm last:border-b-0 hover:bg-muted"
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate font-medium text-foreground">
                    {REPORT_TARGET_TYPE_LABELS[r.targetType]} 신고 · {r.reason}
                  </span>
                  <span className="text-xs text-muted-foreground">{formatDate(r.createdAt)}</span>
                </div>
                <span className="shrink-0 rounded-full bg-warning-muted px-2.5 py-1 text-xs font-medium text-warning">
                  {REPORT_STATUS_LABELS[r.status]}
                </span>
              </Link>
            ))}
          </div>
        )}
      </section>}

      {can(admin, "settings.manage") && <GoogleTestModeToggle
        initialEnabled={appSettings.googleTestModeEnabled}
        updatedByNickname={appSettings.updatedByNickname}
        updatedAt={appSettings.updatedByNickname ? appSettings.updatedAt : null}
      />}
    </div>
  );
}
