import { loadFunnelSteps } from "@/lib/metrics/pathAnalysis";
import { FUNNEL_STEP_LABELS, type FunnelColumn } from "@/lib/metrics/postFunnelReport";

const COLUMN_LABELS: Record<string, string> = {
  "lost.guest": "분실·비로그인 진입",
  "lost.member": "분실·로그인 진입",
  "found.guest": "습득·비로그인 진입",
  "found.member": "습득·로그인 진입",
};
const pct = (value: number | null) => (value === null ? "-" : `${(100 * value).toFixed(1)}%`);
const fmt = (n: number) => n.toLocaleString("ko-KR");

// Where the biggest loss of each column is, in one line, for a quick read
// before the table (분석 센터: 어디서 가장 많이 이탈하는가).
export function biggestDropLine(column: FunnelColumn): string | null {
  const stage = column.stages.find((s) => s.step === column.biggestDrop);
  if (!stage || !stage.previous || stage.drop === null) return null;
  return `${COLUMN_LABELS[`${column.board}.${column.cohort}`]}: ${FUNNEL_STEP_LABELS[stage.previous]} → ${FUNNEL_STEP_LABELS[stage.step]} 구간에서 ${fmt(stage.drop)}건 이탈(${pct(1 - (stage.rate ?? 0))})`;
}

export async function PostFunnelStats({ from, until }: { from: string; until: string }) {
  const columns = await loadFunnelSteps(from, until);
  const headline = columns.map(biggestDropLine).filter((line): line is string => line !== null);
  const rows = columns[0]?.stages.map((s) => s.step) ?? [];
  return (
    <section data-stats-section="게시글 등록 전환" className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">게시글 등록 전환</h2>
      <p className="text-xs text-muted-foreground">
        진입일(KST) 기준, 같은 탭·게시판에서 24시간 이내의 작성 시도를 한 번 집계합니다. 새로고침·로그인 복귀는 새 진입이 아닙니다. 관리자와 통계 제외 브라우저는 제외합니다. 작성
        내용·사진·계정 식별자는 수집하지 않습니다.
      </p>
      {headline.length > 0 && (
        <ul className="list-disc pl-5 text-sm text-foreground" aria-label="가장 큰 이탈 구간">
          {headline.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      <div className="overflow-x-auto">
        <table className="w-full whitespace-nowrap text-sm">
          <thead>
            <tr>
              <th className="text-left">단계</th>
              {columns.map((c) => (
                <th key={`${c.board}.${c.cohort}`} className="p-2">
                  {COLUMN_LABELS[`${c.board}.${c.cohort}`]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((step) => (
              <tr key={step}>
                <th className="whitespace-nowrap p-2 text-left font-normal">{FUNNEL_STEP_LABELS[step]}</th>
                {columns.map((c) => {
                  const stage = c.stages.find((s) => s.step === step);
                  const entered = c.stages[0]?.count ?? 0;
                  const key = `${c.board}.${c.cohort}`;
                  if (!stage) return <td key={key} className="p-2 text-center">해당 없음</td>;
                  if (entered === 0) return <td key={key} className="p-2 text-center">미측정</td>;
                  const worst = c.biggestDrop === step;
                  return (
                    <td key={key} className={`p-2 text-center ${worst ? "font-semibold text-primary" : ""}`}>
                      {fmt(stage.count)} ({pct(stage.ofEntered)})
                      {stage.previous && (
                        <span className="block text-xs font-normal text-muted-foreground">
                          이전 단계 대비 {pct(stage.rate)} · 이탈 {fmt(stage.drop ?? 0)}
                          {worst ? " · 최대 이탈" : ""}
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">
        괄호의 분모는 각 열의 작성 화면 진입 수입니다. 로그인 전환율은 비로그인 진입 열의 로그인 성공 ÷ 로그인 시작입니다. 완료는 서버의 게시글 생성 성공이며 사진 업로드
        성공률과는 다릅니다. 보관 제한·네트워크·통계 차단으로 측정이 누락될 수 있고, 최근 진입 코호트는 24시간 동안 진행 중입니다.
      </p>
    </section>
  );
}
