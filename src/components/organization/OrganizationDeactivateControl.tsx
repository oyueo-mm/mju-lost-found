"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { deactivateOrganizationAction } from "@/app/(main)/organizations/[id]/settings/actions";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/client";

// Phase 12-4 §22 / Phase 12-9 §7/§8: 삭제가 아니라 ACTIVE -> INACTIVE
// 전환(사용자 화면 표현은 "폐쇄" -- 내부적으로는 기존 deactivateOrganization()
// 서비스 함수/OrganizationStatus.INACTIVE를 그대로 재사용, 새 상태를 추가하지
// 않는다). LEADER 본인이 실행 즉시 되돌릴 방법이 이 UI에는 없으므로(재활성화는
// Phase 12-6의 Platform Admin 단체 관리 페이지 전용) 확인 대화상자를 반드시
// 거친다.
export function OrganizationDeactivateControl({ organizationId }: { organizationId: number }) {
  const { t } = useI18n();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleDeactivate() {
    if (!window.confirm(t("organization.deactivateConfirm"))) return;
    setPending(true);
    setError(null);
    const result = await deactivateOrganizationAction(organizationId);
    setPending(false);
    if ("error" in result) {
      setError(result.error);
      return;
    }
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-muted-foreground">{t("organization.deactivateHint")}</p>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <Button variant="destructive" size="sm" disabled={pending} onClick={handleDeactivate} className="self-start">
        {pending ? t("organization.processing") : t("organization.deactivate")}
      </Button>
    </div>
  );
}
