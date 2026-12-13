import { loadSearchDemand, type SearchDemandReport, type TermDemand } from "@/lib/metrics/searchDemandReport";

const fmt = (n: number) => n.toLocaleString("ko-KR");
const pct = (value: number | null) => (value === null ? "-" : `${(100 * value).toFixed(1)}%`);
const BOARD_LABELS: Record<string, string> = { all: "전체", lost: "분실", found: "습득" };

function TermTable({ rows, caption }: { rows: TermDemand[]; caption: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full whitespace-nowrap text-sm">
        <caption className="mb-1 text-left text-xs font-medium text-muted-foreground">{caption}</caption>
        <thead>
          <tr>
            <th className="p-2 text-left">검색 낱말</th>
            <th className="p-2 text-left">게시판</th>
            <th className="p-2 text-right">검색 수</th>
            <th className="p-2 text-right">결과 0건</th>
            <th className="p-2 text-right">0건 비율</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => (
            <tr key={`${t.board}.${t.term}`} className="border-t border-border">
              <th className="p-2 text-left font-normal">{t.term}</th>
              <td className="p-2">{BOARD_LABELS[t.board]}</td>
              <td className="p-2 text-right">{fmt(t.searches)}</td>
              <td className="p-2 text-right">{fmt(t.zero)}</td>
              <td className="p-2 text-right">{pct(t.zeroRate)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SearchDemandView({ report }: { report: SearchDemandReport }) {
  return (
    <section data-stats-section="검색 낱말·미충족 수요" className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">검색 낱말·미충족 수요</h2>
      <p className="text-xs text-muted-foreground">
        검색 글은 저장하지 않고, 정한 낱말(물품·브랜드·색상)만 집계합니다. 3회 이상 검색된 낱말만 표시하며, 낱말 합계는 90일까지만 보관합니다. 결과 0건은 좁힘 필터 없이 찾은 검색
        중 결과가 없었던 수입니다.
      </p>
      {report.since === null ? (
        <p className="rounded-card border border-border bg-muted/50 px-3 py-2 text-xs text-muted-foreground">미측정: 이 기간에 집계된 검색이 없습니다.</p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            {report.since}부터 측정{report.termsFrom ? ` · 낱말 합계는 ${report.termsFrom}부터` : ""} · 3회 미만이라 숨긴 낱말 {fmt(report.hidden)}개
          </p>
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap text-sm">
              <thead>
                <tr>
                  <th className="p-2 text-left">게시판</th>
                  <th className="p-2 text-right">검색 수</th>
                  <th className="p-2 text-right">결과 0건</th>
                  <th className="p-2 text-right">0건 비율</th>
                  <th className="p-2 text-right">기타 검색(내용 미저장)</th>
                </tr>
              </thead>
              <tbody>
                {report.boards.map((b) => (
                  <tr key={b.board} className="border-t border-border">
                    <th className="p-2 text-left font-normal">{BOARD_LABELS[b.board]}</th>
                    <td className="p-2 text-right">{fmt(b.searches)}</td>
                    <td className="p-2 text-right">{fmt(b.zero)}</td>
                    <td className="p-2 text-right">{pct(b.zeroRate)}</td>
                    <td className="p-2 text-right">{fmt(b.other)}{b.other ? ` (0건 ${fmt(b.otherZero)})` : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {report.unmet.length > 0 ? (
            <TermTable rows={report.unmet} caption="미충족 수요: 결과 0건이 많은 낱말" />
          ) : (
            <p className="text-xs text-muted-foreground">미충족 수요로 표시할 낱말이 아직 없습니다(결과 0건 3회 이상 기준).</p>
          )}
          {report.terms.length > 0 && <TermTable rows={report.terms} caption="많이 검색된 낱말" />}
        </>
      )}
    </section>
  );
}

export async function SearchDemandStats({ from, until, today }: { from: string; until: string; today: string }) {
  return <SearchDemandView report={await loadSearchDemand(from, until, today)} />;
}
