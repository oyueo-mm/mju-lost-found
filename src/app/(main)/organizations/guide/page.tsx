import { ShieldIcon } from "@/components/icons";
import { getTranslator } from "@/lib/i18n/server";

function GuideSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2 rounded-card border border-border bg-card p-5">
      <h2 className="text-sm font-semibold text-foreground">{title}</h2>
      <div className="flex flex-col gap-2 text-sm text-muted-foreground">{children}</div>
    </section>
  );
}

// Phase 12-10 §8: Footer의 "단체 이용 안내" 링크가 향하는 정적 설명 페이지.
// 여기 적힌 내용은 전부 실제 구현(organization/service.ts,
// OrganizationDeactivateControl, AttributionLink 등)과 반드시 일치해야
// 한다 -- 실제로 없는 기능(단체 물리 삭제, 보관 장소 등)은 설명하지 않는다.
// 인증/데이터 조회가 필요 없는 순수 정적 페이지라 로그인 여부와 무관하게
// 누구나 볼 수 있다(/policy/* 페이지들과 동일한 posture).
export default async function OrganizationGuidePage() {
  const t = await getTranslator();
  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center gap-3">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary-muted text-primary">
          <ShieldIcon className="size-5" />
        </span>
        <h1 className="text-lg font-semibold text-foreground">{t("organization.guide")}</h1>
      </div>

      <GuideSection title={t("orgGuide.what.title")}>
        <p>{t("orgGuide.what.body")}</p>
      </GuideSection>

      <GuideSection title={t("orgGuide.join.title")}>
        <p>{t("orgGuide.join.body")}</p>
      </GuideSection>

      <GuideSection title={t("orgGuide.post.title")}>
        <p>{t("orgGuide.post.body")}</p>
        <p>{t("orgGuide.post.author")}</p>
      </GuideSection>

      <GuideSection title={t("orgGuide.admin.title")}>
        <p>{t("orgGuide.admin.body")}</p>
      </GuideSection>

      <GuideSection title={t("orgGuide.close.title")}>
        <p>{t("orgGuide.close.body")}</p>
      </GuideSection>
    </div>
  );
}
