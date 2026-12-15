import { requireReadyUser } from "@/lib/auth/session";
import { listKeywordAlerts } from "@/lib/keywordAlert/service";
import { KeywordAlertManager } from "@/components/keywordAlert/KeywordAlertManager";
import { getTranslator } from "@/lib/i18n/server";
import { keywordAlertPrefillOf, keywordAlertPrefillPath } from "@/lib/keywordAlert/prefill";

// 키워드 알림 Phase: "mypost" LoginReason 재사용 -- /me/comments와 동일한
// 이유(src/lib/auth/session.ts의 LoginReason은 새 페이지마다 늘리지
// 않는다는 기존 관례, 그 파일 자신의 주석 참고). userId는 언제나 세션에서
// 만 오므로, 다른 사용자의 알림 규칙을 URL로 볼 수 있는 경로가 없다.
export default async function KeywordAlertsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // 0건 화면의 "새 글 알림 받기" (S-1): the search words and board fill the
  // new-alert form; nothing is saved until the user presses 저장. Sign-in
  // comes back here with the same (re-validated) values.
  const prefill = keywordAlertPrefillOf(await searchParams);
  const user = await requireReadyUser("mypost", keywordAlertPrefillPath(prefill));
  const t = await getTranslator();

  let alerts;
  try {
    alerts = await listKeywordAlerts(user);
  } catch (error) {
    console.error("Failed to load keyword alerts", error);
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold text-foreground">{t("keywordAlert.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("keywordAlert.description")}</p>
      </div>

      {!alerts ? (
        <div className="rounded-card border border-destructive/30 bg-destructive-muted p-10 text-center text-sm text-destructive">
          {t("common.networkError")}
        </div>
      ) : (
        <KeywordAlertManager alerts={alerts} prefill={prefill} />
      )}
    </div>
  );
}
