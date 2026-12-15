import { Count, Group, Note, RateValue } from "@/components/admin/dashboard/primitives";
import { rateOf } from "@/lib/metrics/dashboardMeasure";
import { STATUS_CHECK_FOLLOW_DAYS, type StatusCheckReport } from "@/lib/metrics/statusCheckReport";

// 반환 영역 > 오래된 글 상태 확인 알림 (R-3, lib/posts/statusCheck.ts).
// Counts from existing rows only; no causal claim.

export function StatusCheckView({ report }: { report: StatusCheckReport | null }) {
  return (
    <Group
      id="stats-status-check"
      title="오래된 글 상태 확인 알림"
      note={`등록 14일·30일이 지나도 열려 있는 글의 작성자에게 보낸 앱 알림과, 그 뒤 ${STATUS_CHECK_FOLLOW_DAYS}일 안의 완료 표시`}
      help={
        <ul>
          <li>매일 한 번, 등록 14일·30일이 지난 글 중 아직 찾는 중·보관 중인 글의 작성자에게 앱 알림을 글마다 한 번씩 보냅니다(기관 보관 습득물·숨김·삭제 글과 탈퇴한 작성자 제외, 정지된 작성자는 받음, 웹 푸시 없음). 이 기능을 켠 뒤 등록 14~17일·30~33일 사이인 글만 대상이라 오래된 글에 한꺼번에 보내지 않습니다.</li>
          <li>완료 비율은 보낸 지 {STATUS_CHECK_FOLLOW_DAYS}일이 지난 알림만 분모로 하며, 그 {STATUS_CHECK_FOLLOW_DAYS}일 안에 글이 실제로 찾음·완료로 바뀐 비율입니다. 알림 때문에 바뀌었다고 단정할 수는 없습니다.</li>
          <li>새로 저장하는 값은 없습니다. 알림 기록과 게시글 상태 변경 기록만 읽어 합계를 냅니다.</li>
        </ul>
      }
    >
      {!report ? (
        <Note>상태 확인 알림을 읽지 못했습니다.</Note>
      ) : report.sent === 0 ? (
        <p className="text-xs text-muted-foreground">이 기간에 보낸 상태 확인 알림이 없습니다. 이 기능을 배포하기 전 기간이면 보낸 적이 없는 것입니다.</p>
      ) : (
        <dl data-status-check-report className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-sm">
          <dt className="text-muted-foreground">보낸 알림</dt>
          <dd className="text-right font-semibold tabular-nums text-foreground"><Count value={report.sent} unit="건" /></dd>
          <dt className="text-muted-foreground">{STATUS_CHECK_FOLLOW_DAYS}일이 지난 알림</dt>
          <dd className="text-right font-semibold tabular-nums text-foreground"><Count value={report.matured} unit="건" /></dd>
          <dt className="text-muted-foreground">그중 {STATUS_CHECK_FOLLOW_DAYS}일 안 완료 표시</dt>
          <dd className="text-right font-semibold tabular-nums text-foreground">
            <Count value={report.doneWithin} unit="건" /> <span className="font-normal text-muted-foreground">(<RateValue rate={rateOf(report.doneWithin, report.matured)} />)</span>
          </dd>
        </dl>
      )}
    </Group>
  );
}
