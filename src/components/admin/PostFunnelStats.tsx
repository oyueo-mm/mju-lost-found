import { prisma } from "@/lib/db/prisma";
import { FUNNEL_STEPS } from "@/lib/metrics/postFunnel";

const LABELS = ["작성 화면 진입", "작성 시작", "등록 클릭", "로그인 시작", "로그인 성공", "게시글 등록 완료"];
export async function PostFunnelStats({ from, until }: { from: string; until: string }) {
  const rows = await prisma.$queryRaw<{ metric: string; n: bigint | number }[]>`
    SELECT "metric", sum("value") AS n FROM "MetricDaily"
    WHERE "metric" LIKE 'post_funnel.v1.%' AND "day" >= ${from}::date AND "day" < ${until}::date
    GROUP BY "metric"`.catch(() => []);
  const counts = new Map((rows ?? []).map(r => [r.metric, Number(r.n)]));
  return <section data-stats-section="게시글 등록 전환" className="flex flex-col gap-3">
    <h2 className="text-base font-semibold">게시글 등록 전환</h2>
    <p className="text-xs text-muted-foreground">진입일(KST) 기준, 같은 탭·게시판에서 24시간 이내의 작성 시도를 한 번 집계합니다. 새로고침·로그인 복귀는 새 진입이 아닙니다. 관리자와 통계 제외 브라우저는 제외합니다. 작성 내용·사진·계정 식별자는 수집하지 않습니다.</p>
    <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr><th className="text-left">단계</th>{["분실·비로그인 진입", "분실·로그인 진입", "습득·비로그인 진입", "습득·로그인 진입"].map(label => <th key={label} className="p-2">{label}</th>)}</tr></thead>
      <tbody>{FUNNEL_STEPS.map((step, index) => <tr key={step}><th className="whitespace-nowrap p-2 text-left font-normal">{LABELS[index]}</th>{(["lost", "found"] as const).flatMap(board => (["guest", "member"] as const).map(cohort => {
        const count = counts.get(`post_funnel.v1.${board}.${cohort}.${step}`) ?? 0;
        const base = counts.get(`post_funnel.v1.${board}.${cohort}.enter`) ?? 0;
        return <td key={`${board}.${cohort}`} className="p-2 text-center">{cohort === "member" && step.startsWith("login_") ? "해당 없음" : base === 0 ? "미측정" : `${count.toLocaleString("ko-KR")} (${(100 * count / base).toFixed(1)}%)`}</td>;
      }))}</tr>)}</tbody></table></div>
    <p className="text-xs text-muted-foreground">괄호의 분모는 각 열의 작성 화면 진입 수입니다. 로그인 전환율은 비로그인 진입 열의 로그인 성공 ÷ 로그인 시작입니다. 완료는 서버의 게시글 생성 성공이며 사진 업로드 성공률과는 다릅니다. 보관 제한·네트워크·통계 차단으로 측정이 누락될 수 있고, 최근 진입 코호트는 24시간 동안 진행 중입니다.</p>
  </section>;
}
