import { notFound, redirect } from "next/navigation";

import { requireActiveUser } from "@/lib/auth/session";
import {
  getOrganizationById,
  getOrganizationMembers,
  getOrganizationRole,
  listJoinRequestsForOrganization,
} from "@/lib/organization/service";
import { OrganizationProfileEditForm } from "@/components/organization/OrganizationProfileEditForm";
import { OrganizationJoinRequestQueue } from "@/components/organization/OrganizationJoinRequestQueue";
import { OrganizationMemberManagement } from "@/components/organization/OrganizationMemberManagement";
import { OrganizationLeadershipTransfer } from "@/components/organization/OrganizationLeadershipTransfer";
import { OrganizationDeactivateControl } from "@/components/organization/OrganizationDeactivateControl";
import { getTranslator } from "@/lib/i18n/server";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded-card border border-border bg-card p-5">
      <h2 className="text-sm font-semibold text-foreground">{title}</h2>
      {children}
    </section>
  );
}

// Phase 12-4 §10/§26: 페이지 자체의 requireActiveUser() + getOrganizationRole()
// 확인은 첫 방어선일 뿐이다 -- 아래에서 렌더링하는 모든 액션(프로필 수정,
// 가입 신청 승인/거절, 멤버 관리, LEADER 승계, 비활성화)은 각자 자신의
// 서비스 함수 안에서 canManageOrganization/canManageMembers/canAppointAdmin/
// canRemoveMember/canTransferLeadership/canDeactivateOrganization을 다시
// 확인한다. LEADER/ADMIN이 아니면 이 페이지 자체가 렌더링되지 않고 "/"로
// redirect -- requireAdmin()이 비관리자를 처리하는 것과 동일한 관례("접근
// 거부" 전용 페이지가 이 앱에 없음).
export default async function OrganizationSettingsPage({ params }: { params: Promise<{ id: string }> }) {
  const t = await getTranslator();
  const user = await requireActiveUser();

  const { id: idParam } = await params;
  const id = Number(idParam);
  if (!Number.isInteger(id)) notFound();

  const organization = await getOrganizationById(id);
  if (!organization) notFound();

  const myRole = await getOrganizationRole(id, user.id);
  if (myRole !== "leader" && myRole !== "admin") redirect("/");

  const [members, joinRequestsResult] = await Promise.all([
    getOrganizationMembers(id),
    listJoinRequestsForOrganization(user.id, id),
  ]);
  const joinRequests = joinRequestsResult.kind === "ok" ? joinRequestsResult.data : [];

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-semibold text-foreground">{t("organization.settingsTitle", { name: organization.name })}</h1>
        {/* Phase 12-9 §8: 폐쇄(INACTIVE) 여부를 설정 페이지 자체에서도 항상
            보여준다 -- 폐쇄 버튼은 ACTIVE일 때만 보이므로, 폐쇄 후에는 이
            배지가 유일하게 현재 상태를 알려주는 표시가 된다. */}
        {organization.status === "inactive" && (
          <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
            {t("organization.closed")}
          </span>
        )}
      </div>

      <Section title={t("organization.title")}>
        <OrganizationProfileEditForm organizationId={id} organization={organization} />
      </Section>

      <Section title={t("organization.join")}>
        <OrganizationJoinRequestQueue organizationId={id} requests={joinRequests} />
      </Section>

      <Section title={t("organization.members")}>
        <OrganizationMemberManagement organizationId={id} members={members} myRole={myRole} myUserId={user.id} />
      </Section>

      {myRole === "leader" && (
        <Section title={t("organization.transferLeadership")}>
          <OrganizationLeadershipTransfer organizationId={id} members={members} myUserId={user.id} />
        </Section>
      )}

      {myRole === "leader" && organization.status === "active" && (
        <Section title={t("organization.deactivate")}>
          <OrganizationDeactivateControl organizationId={id} />
        </Section>
      )}
    </div>
  );
}
