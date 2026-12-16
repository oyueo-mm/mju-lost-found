import { fmt, Group, Note, State } from "@/components/admin/dashboard/primitives";
import { RETURN_ROUTE_LABELS, RETURN_ROUTES } from "@/lib/posts/returnRouteCodes";
import {
  RETURN_ROUTE_MIN_ROW,
  routeRowShown,
  routeTotal,
  type ReturnRouteReport,
  type RouteCounts,
} from "@/lib/metrics/returnRoutes";

// 반환 경로 (R-2) inside 물품 반환·기관 운영: how items changed hands, as told
// (optionally) by authors right after marking a post done on its page.
// Counts only; staff answers are shown only to viewers who may see every
// admin's activity (the same boundary as 관리자 페이지뷰). Counts cover only
// finished Monday-to-Sunday weeks and rows of a few answers are hidden
// (lib/metrics/returnRoutes.ts) so an answer cannot be traced back to a post
// through its public completion date.

function share(n: number, total: number) {
  return total >= 20 ? ` (${Math.round((n / total) * 100)}%)` : "";
}

function Column({ counts }: { counts: RouteCounts }) {
  const total = routeTotal(counts);
  if (!routeRowShown(counts)) {
    return (
      <>
        {RETURN_ROUTES.map((r) => (
          <td key={r} className="py-1.5 pr-3 text-right text-muted-foreground">
            –
          </td>
        ))}
        <td data-return-route-small className="py-1.5 text-right text-muted-foreground">
          응답 {RETURN_ROUTE_MIN_ROW}건 미만
        </td>
      </>
    );
  }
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

const lastDay = (until: string) => new Date(Date.parse(`${until}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

export function ReturnRouteView({ report, until, showStaff }: { report: ReturnRouteReport | null; until: string; showStaff: boolean }) {
  // outside the admin-activity boundary, the first day is judged by member answers only
  const since = report ? (showStaff ? report.since : report.memberSince) : null;
  const measured = !!since && since < until;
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
          <li>
            답한 사람을 짐작할 수 없도록 조회 기간 안의 끝난 주(월~일)만 주 단위로 합산합니다. 진행 중인 이번 주와 기간 양 끝의 일부 주는 빠지며, 응답이 {RETURN_ROUTE_MIN_ROW}건 미만인 줄은 숫자를 가립니다.
          </li>
          <li>운영 측(관리 권한이 있는 계정) 답은 관리자 활동 전체 조회 권한이 있을 때만 보입니다.</li>
        </ul>
      }
    >
      {!report ? (
        <Note>반환 경로를 읽지 못했습니다.</Note>
      ) : !measured ? (
        <p className="text-xs text-muted-foreground">
          <State kind="unmeasured" /> {since ? `${since}부터 집계합니다.` : "아직 응답이 없거나 이 기능 배포 전 기간입니다."}
        </p>
      ) : !report.window ? (
        <p data-return-route-short className="text-xs text-muted-foreground">
          조회 기간 안에 끝난 주(월~일)가 없어 보이지 않습니다. 답한 사람을 짐작할 수 없도록 끝난 주 단위로만 합산합니다.
        </p>
      ) : (
        <div tabIndex={0} className="overflow-x-auto rounded focus-visible:outline-2 focus-visible:outline-primary">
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
          <p data-return-route-window className="mt-1 text-[11px] text-muted-foreground">
            {report.window.from} ~ {lastDay(report.window.until)} 끝난 {report.window.weeks}주 합계 · {since}부터 집계
          </p>
        </div>
      )}
    </Group>
  );
}
