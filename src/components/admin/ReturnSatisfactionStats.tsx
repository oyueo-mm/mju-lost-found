import { HIDDEN_BUCKET, SATISFACTION_MIN_ROW, REVISIT_DAYS, type SatisfactionReport, type SatisfactionRow } from "@/lib/metrics/returnSatisfaction";
import { Section } from "@/components/admin/StatsBlocks";

// 운영 통계 > 반환 만족도(단계 5 N-7). 별도 동의를 받은 만족도만, 반환 기록과
// 연결한 합계로 보여 준다(lib/metrics/returnSatisfaction.ts). 사람·게시글·반환
// 단위 목록은 없고, 응답이 적은 칸은 숫자를 숨긴다.

const LABELS: Record<string, Record<string, string>> = {
  side: { owner: "돌려받은 분", finder: "돌려준 분" },
  duration: { same_day: "등록 당일", d1_3: "1~3일", d4_7: "4~7일", d8_plus: "8일 이상" },
  route: { institution: "기관 보관·문의", person: "개인 간 채팅" },
  recommendation: { yes: "AI 추천에서 연 채팅", no: "그 밖의 채팅" },
  revisit: { yes: `${REVISIT_DAYS}일 안에 다시 방문`, no: "다시 방문 없음", pending: `${REVISIT_DAYS}일이 아직 지나지 않음` },
};

const pct = (n: number, total: number) => `${Math.round((n / total) * 100)}%`;

function Table({ title, rows, kind }: { title: string; rows: SatisfactionRow[]; kind?: keyof typeof LABELS }) {
  if (rows.length === 0) return null;
  if (rows.every((r) => r.counts === null)) {
    return (
      <div className="flex min-w-0 flex-col gap-2">
        <h4 className="text-xs font-semibold text-foreground">{title}</h4>
        <p className="text-xs text-muted-foreground">표본 부족: 응답이 적어 이 표는 숨겼습니다</p>
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h4 className="text-xs font-semibold text-foreground">{title}</h4>
      <div className="overflow-x-auto" tabIndex={0}>
        <table className="w-full text-left text-xs tabular-nums">
          <thead className="text-muted-foreground">
            <tr>
              <th scope="col" className="py-1 pr-3 font-medium">구분</th>
              <th scope="col" className="py-1 pr-3 font-medium">응답</th>
              <th scope="col" className="py-1 pr-3 font-medium">좋았어요</th>
              <th scope="col" className="py-1 pr-3 font-medium">보통이에요</th>
              <th scope="col" className="py-1 font-medium">아쉬웠어요</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((r) => (
              <tr key={r.bucket}>
                <th scope="row" className="py-1.5 pr-3 font-normal text-foreground">{r.bucket === HIDDEN_BUCKET ? "그 밖의 분류" : ((kind && LABELS[kind][r.bucket]) ?? r.bucket)}</th>
                {r.counts && r.n !== null ? (
                  <>
                    <td className="py-1.5 pr-3">{r.n}</td>
                    <td className="py-1.5 pr-3">{pct(r.counts.good, r.n)}</td>
                    <td className="py-1.5 pr-3">{pct(r.counts.okay, r.n)}</td>
                    <td className="py-1.5">{pct(r.counts.bad, r.n)}</td>
                  </>
                ) : (
                  <td colSpan={4} className="py-1.5 text-muted-foreground">
                    응답이 적은 칸을 보호하려고 가렸습니다
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ReturnSatisfactionStats({ report }: { report: SatisfactionReport }) {
  return (
    <div data-return-satisfaction className="mt-6">
      <Section
        plain
        title="반환 만족도"
        description={
          <p>
            반환 기록과 연결하는 데 따로 동의한 만족도만 셉니다(전체 {report.total}건, 기간과 관계없이 지금까지). 사람·게시글 단위 목록은 없고, 응답이{" "}
            {SATISFACTION_MIN_ROW}건 미만인 칸과, 같은 표의 합계나 두 표를 맞대어 빼서 {SATISFACTION_MIN_ROW}건 미만의 답이 계산되지 않도록 함께
            가린 칸·표는 응답 수까지 숨깁니다. 세 개 이상의 표를 조합한 추정까지 막지는 못하니 가린 값을 추정하지 마세요. 재방문은 반환 다음 날부터{" "}
            {REVISIT_DAYS}일 안에 로그인 상태로 이용했는지를 가명 표식으로 확인합니다. 추천 이용 여부는 추천 카드에서 채팅을 열었는지를 기록한 값이라 참고용입니다.
          </p>
        }
      >
        {report.total === 0 ? (
          <p className="text-xs text-muted-foreground">아직 동의한 만족도 응답이 없습니다.</p>
        ) : (
          <div className="grid gap-6 lg:grid-cols-2">
            <Table title="답한 사람" rows={report.bySide} kind="side" />
            <Table title="반환까지 걸린 시간(글 등록부터)" rows={report.byDuration} kind="duration" />
            <Table title="물품 분류" rows={report.byCategory} />
            <Table title="반환 방식" rows={report.byRoute} kind="route" />
            <Table title="추천 이용" rows={report.byRecommendation} kind="recommendation" />
            <Table title="이후 재방문" rows={report.byRevisit} kind="revisit" />
          </div>
        )}
      </Section>
    </div>
  );
}
