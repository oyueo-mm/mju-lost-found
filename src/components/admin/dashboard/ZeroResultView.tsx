import { Count, Group, Note, State } from "@/components/admin/dashboard/primitives";
import type { ZeroResultReport } from "@/lib/metrics/zeroResultReport";

// 검색 영역 > 결과 없는 검색 뒤 행동 (S-1): presses on the 0건 화면's next
// steps and the keyword alerts actually created from there. Counts only.
// No rate against 결과 없는 검색: that figure counts only searches without
// 좁힘 필터, while the 0건 화면 also appears for filtered and AI/이미지
// searches, so the two have different bases.

export function ZeroResultView({ report, from }: { report: ZeroResultReport | null; from: string }) {
  const help = (
    <ul>
      <li>검색 결과가 0건인 화면(통합 검색·게시판 검색·AI·이미지 검색)에 보이는 버튼을 누른 횟수입니다. 사람 수가 아니라 횟수이며, 검색어는 저장하지 않습니다.</li>
      <li>알림 추가는 그 화면에서 키워드 알림으로 넘어가 로그인 후 실제로 저장까지 마친 횟수입니다. 넘어온 화면을 연 동안 처음 만든 알림 하나만 세며, 그 화면을 다시 열면 다시 셀 수 있습니다. 브라우저가 붙인 표시를 믿는 값이라 대략적인 값으로 봅니다.</li>
      <li>짧은 검색(세 단어까지)만 키워드로 채워 넘기고, AI 검색과 긴 문장은 채우지 않습니다.</li>
      <li>분실물 글 올리기는 버튼을 누른 횟수입니다. 실제 등록 여부는 이 값으로 알 수 없으며, 게시글 등록·전환 영역의 퍼널은 진입 경로를 나누지 않습니다.</li>
      <li>관리자·테스트 계정과 통계 수집을 거부한 브라우저는 제외합니다. 위 “결과 없는 검색”과는 집계 기준이 달라 비율을 계산하지 않습니다.</li>
    </ul>
  );
  if (!report) {
    return (
      <Group id="stats-zero-result" title="결과 없는 검색 뒤 행동" help={help}>
        <State kind="unmeasured" text="불러오지 못했습니다" />
      </Group>
    );
  }
  if (!report.since) {
    return (
      <Group id="stats-zero-result" title="결과 없는 검색 뒤 행동" help={help}>
        <Note>아직 기록이 없습니다. 이 기능을 배포한 뒤 0건 화면의 버튼을 처음 누른 날부터 집계합니다(0회가 아니라 기록 없음).</Note>
      </Group>
    );
  }
  const partial = report.since > from;
  return (
    <Group id="stats-zero-result" title="결과 없는 검색 뒤 행동" note={partial ? `${report.since}부터 집계 · 그 전 기간은 포함되지 않음` : `${report.since}부터 측정`} help={help}>
      <dl data-zero-result-report className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-foreground">새 글 알림 받기 누름</dt>
        <dd className="text-right font-semibold tabular-nums text-foreground"><Count value={report.alert} unit="회" /></dd>
        <dt className="pl-3 text-muted-foreground">└ 실제로 알림 추가</dt>
        <dd className="text-right font-semibold tabular-nums text-foreground"><Count value={report.alertCreated} unit="회" /></dd>
        <dt className="text-muted-foreground">분실물 글 올리기 누름</dt>
        <dd className="text-right font-semibold tabular-nums text-foreground"><Count value={report.lostPost} unit="회" /></dd>
      </dl>
    </Group>
  );
}
