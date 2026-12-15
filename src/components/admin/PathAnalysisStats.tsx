import { loadTransitions } from "@/lib/metrics/pathAnalysis";
import { PAGE_KIND_LABELS } from "@/lib/metrics/visits";

const fmt = (n: number) => n.toLocaleString("ko-KR");
const pct = (value: number | null) => (value === null ? "-" : `${(100 * value).toFixed(1)}%`);

// 화면 이동: for each screen, how visitors arrived, where they went next and
// how often the visit ended there. Anonymous daily totals only (no person's
// path, URL or query).
export async function PathAnalysisStats({ from, until }: { from: string; until: string }) {
  const report = await loadTransitions(from, until);
  return (
    <section data-stats-section="화면 이동" className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">화면 이동</h2>
      <p className="text-xs text-muted-foreground">
        화면 종류별로 방문 시작·유입·다음 화면·종료 비율을 보여 줍니다. 개인별 경로·주소·검색어는 저장하지 않고 일별 합계만 사용합니다. 새 탭으로 연 링크는 이동으로 세지 않으며,
        관리자와 통계 제외 브라우저는 제외합니다.
      </p>
      {report.since === null || report.screens.length === 0 ? (
        <p className="rounded-card border border-border bg-muted/50 px-3 py-2 text-xs text-muted-foreground">미측정: 이 기간에 집계된 화면 이동이 없습니다.</p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            {report.since}부터 측정(그 이전 날짜는 미측정) · 이동 {fmt(report.steps)}회
          </p>
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap text-sm">
              <thead>
                <tr>
                  <th className="p-2 text-left">화면</th>
                  <th className="p-2 text-right">방문 시작</th>
                  <th className="p-2 text-right">다른 화면에서 유입</th>
                  <th className="p-2 text-right">종료 비율</th>
                  <th className="p-2 text-left">다음 화면(상위 5)</th>
                </tr>
              </thead>
              <tbody>
                {report.screens.map((s) => (
                  <tr key={s.kind} className="border-t border-border align-top">
                    <th className="whitespace-nowrap p-2 text-left font-normal">{PAGE_KIND_LABELS[s.kind]}</th>
                    <td className="p-2 text-right">{fmt(s.entries)}</td>
                    <td className="p-2 text-right">{fmt(s.inbound)}</td>
                    <td className="p-2 text-right">{pct(s.exitRate)}</td>
                    <td className="p-2 text-xs">
                      {s.next.length === 0
                        ? "-"
                        : s.next.map((n) => `${PAGE_KIND_LABELS[n.to]} ${pct(n.share)} (${fmt(n.count)})`).join(" · ")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">종료 비율은 (다음 화면으로 이동 + 종료) 중 종료의 비율이며, 다음 화면 비율의 분모도 같습니다.</p>
        </>
      )}
    </section>
  );
}
