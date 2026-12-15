import { fmt, Group, Note, State } from "@/components/admin/dashboard/primitives";
import { RETURN_ROUTE_LABELS, RETURN_ROUTES } from "@/lib/posts/returnRouteCodes";
import { routeTotal, type ReturnRouteReport, type RouteCounts } from "@/lib/metrics/returnRoutes";

// 반환 경로 (R-2) inside 물품 반환·기관 운영: how items changed hands, as told
// (optionally) by authors right after marking a post done on its page.
// Counts only; staff answers are shown only to viewers who may see every
// admin's activity (the same boundary as 관리자 페이지뷰).

function share(n: number, total: number) {
  return total >= 20 ? ` (${Math.round((n / total) * 100)}%)` : "";
}

function Column({ counts }: { counts: RouteCounts }) {
  const total = routeTotal(counts);
  return (
    <>
      {RETURN_ROUTES.map((r) => (
        <td key={r} className="py-1.5 pr-3 text-right">
          {fmt(counts[r])}
          <span className="text-muted-foreground">{share(counts[r], total)}</span>
        </td>
      ))}
      <td className="py-1.5 text-right font-medium">{fmt(total)}</td>
    </>
  );
}

export function ReturnRouteView({ report, until, showStaff }: { report: ReturnRouteReport | null; until: string; showStaff: boolean }) {
  const measured = !!report?.since && report.since < until;
  const rows: { label: string; counts: RouteCounts }[] = report
    ? [
        { label: "분실물 (돌려받은 사람)", counts: report.member.lost },
        { label: "습득물 (돌려준 사람)", counts: report.member.found },
        ...(showStaff
          ? [
              { label: "운영 측 · 분실물", counts: report.internal.lost },
              { label: "운영 측 · 습득물", counts: report.internal.found },
            ]
          : []),
      ]
    : [];
  return (
    <Group
      id="stats-return-route"
      title="완료 시 반환 경로 (선택 응답)"
      note="게시글 화면에서 완료로 바꾼 작성자가 고른 답입니다. 채팅방에서 완료한 반환은 위의 '채팅에서 확인된 반환'에 있습니다."
      help={
        <ul>
          <li>완료 직후 한 번 묻는 선택 질문이라 답하지 않은 완료는 들어가지 않습니다. 비율은 답한 수 안에서의 비율이며(20건 이상일 때), 전체 반환의 비율이 아닙니다.</li>
          <li>게시글이나 계정과 연결하지 않고 날짜별 횟수만 저장합니다. 답을 되돌릴 수 없으므로 완료를 취소해도 횟수는 남습니다.</li>
          <li>운영 측(관리자·기관 담당자) 답은 관리자 활동 전체 조회 권한이 있을 때만 보입니다.</li>
        </ul>
      }
    >
      {!report ? (
        <Note>반환 경로를 읽지 못했습니다.</Note>
      ) : !measured ? (
        <p className="text-xs text-muted-foreground">
          <State kind="unmeasured" /> {report.since ? `${report.since}부터 집계합니다.` : "아직 응답이 없거나 이 기능 배포 전 기간입니다."}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] whitespace-nowrap text-xs tabular-nums">
            <thead className="text-muted-foreground">
              <tr>
                <th className="py-1.5 pr-3 text-left font-medium">작성자</th>
                {RETURN_ROUTES.map((r) => (
                  <th key={r} className="py-1.5 pr-3 text-right font-medium">
                    {RETURN_ROUTE_LABELS[r]}
                  </th>
                ))}
                <th className="py-1.5 text-right font-medium">응답</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.label} className="border-t border-border text-foreground">
                  <th className="py-1.5 pr-3 text-left font-normal">{row.label}</th>
                  <Column counts={row.counts} />
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1 text-[11px] text-muted-foreground">{report.since}부터 집계</p>
        </div>
      )}
    </Group>
  );
}
