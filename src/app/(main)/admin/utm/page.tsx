import Link from "next/link";
import { requirePermission } from "@/lib/auth/session";
import { can } from "@/lib/permissions/check";
import { UtmLinkBuilder } from "@/components/admin/UtmLinkBuilder";
import { WeeklyFoundDigestCopy } from "@/components/admin/WeeklyFoundDigestCopy";
import { kstDay } from "@/lib/metrics/record";
import { loadWeeklyFoundDigest, WEEKLY_DIGEST_DAYS, weeklyFoundDigestText } from "@/lib/posts/weeklyFoundDigest";

export default async function AdminUtmPage() {
  const admin = await requirePermission("promotion.manage");
  // The summary is optional: a DB error leaves the link builder usable.
  const digest = await loadWeeklyFoundDigest().catch(() => null);
  return (
    <div className="flex flex-col gap-6">
      <Link href="/admin" className="text-xs text-muted-foreground">← 관리자 센터</Link>
      <h1 className="text-xl font-semibold">UTM 링크 생성</h1>
      <p className="text-sm text-muted-foreground">홍보 링크와 인쇄용 QR 코드를 만듭니다. 링크는 실제 서비스(mju-find.vercel.app)로 연결됩니다.</p>
      <UtmLinkBuilder month={kstDay().slice(0, 7)} />
      <section aria-labelledby="weekly-digest-title" className="flex flex-col gap-2 rounded-xl border border-border p-4">
        <h2 id="weekly-digest-title" className="text-base font-semibold">주간 습득물 요약 글</h2>
        <p className="text-xs text-muted-foreground">
          최근 {WEEKLY_DIGEST_DAYS}일(오늘 포함)에 올라와 아직 보관 중인 공개 습득물을 캠퍼스·분류별 건수로만 요약합니다.
          제목·설명·장소는 넣지 않습니다. 에브리타임 등에 주 1회 붙여 넣으면 유입 통계에서 everytime / weekly_found로 구분됩니다.
        </p>
        {digest ? (
          <WeeklyFoundDigestCopy text={weeklyFoundDigestText(digest)} />
        ) : (
          <p role="status" className="text-sm text-muted-foreground" data-weekly-digest-error>요약을 불러오지 못했습니다. 잠시 뒤 다시 열어 주세요.</p>
        )}
      </section>
      {can(admin, "stats.operations") && <Link href="/admin/stats" className="text-sm text-primary underline">운영 통계에서 유입 비교 →</Link>}
    </div>
  );
}
