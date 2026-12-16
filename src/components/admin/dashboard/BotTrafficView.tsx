import { Count, Group, Note, State } from "@/components/admin/dashboard/primitives";
import { BOT_CLASSES, BOT_CLASS_LABELS } from "@/lib/metrics/botTraffic";
import type { BotTrafficReport } from "@/lib/metrics/botTrafficReport";

// 서버 상태 영역 > 공개 페이지 요청의 봇 분류 (C-3). 고정 분류의 합계만 보여 준다.

export function BotTrafficView({ report, from }: { report: BotTrafficReport | null; from: string }) {
  const help = (
    <ul>
      <li>분실물·습득물 목록, 검색, 글 상세를 서버가 그린 요청 수를 접속 프로그램(사용자 에이전트) 종류별로 센 값입니다. 사람 수가 아니라 요청 횟수이고, 사용자 에이전트 원문·IP·글 번호는 저장하지 않습니다.</li>
      <li>스스로 밝힌 값만 분류하므로 신분을 숨긴 봇은 &lsquo;일반 브라우저&rsquo;로 셉니다. 일반 브라우저에는 링크 미리 읽기와 앱 안 브라우저 요청도 들어갑니다.</li>
      <li>서버 인스턴스의 메모리에 모아 기록하므로 종료 직전 값은 빠질 수 있는 대략적인 값입니다. 방문 통계(페이지뷰)와는 기준이 달라 서로 비교하지 않습니다.</li>
      <li>봇 비율이 높게 나오면 robots 규칙과 요청 제동을 먼저 점검합니다. 비율만으로 서버 CPU 사용량을 환산하지는 않습니다.</li>
    </ul>
  );
  if (!report) {
    return (
      <Group id="stats-bot-traffic" title="공개 페이지 요청의 접속 종류" help={help}>
        <State kind="unmeasured" text="불러오지 못했습니다" />
      </Group>
    );
  }
  if (!report.since) {
    return (
      <Group id="stats-bot-traffic" title="공개 페이지 요청의 접속 종류" help={help}>
        <Note>아직 기록이 없습니다. 이 기능을 배포한 뒤 공개 페이지가 처음 열린 날부터 집계합니다(0건이 아니라 기록 없음).</Note>
      </Group>
    );
  }
  const partial = report.since > from;
  const share = (n: number) => (report.total > 0 ? `${((n / report.total) * 100).toFixed(1)}%` : "-");
  return (
    <Group
      id="stats-bot-traffic"
      title="공개 페이지 요청의 접속 종류"
      note={partial ? `${report.since}부터 집계 · 그 전 기간은 포함되지 않음` : `${report.since}부터 측정`}
      help={help}
    >
      <dl data-bot-traffic-report className="grid grid-cols-[1fr_auto_auto] gap-x-4 gap-y-2 text-sm">
        {BOT_CLASSES.map((cls) => (
          <div key={cls} className="contents">
            <dt className="text-muted-foreground">{BOT_CLASS_LABELS[cls]}</dt>
            <dd className="text-right font-semibold tabular-nums text-foreground">
              <Count value={report.counts[cls]} unit="회" />
            </dd>
            <dd className="w-14 text-right text-xs tabular-nums text-muted-foreground">{share(report.counts[cls])}</dd>
          </div>
        ))}
        <dt className="border-t border-border pt-2 text-muted-foreground">사람이 아닌 접속 합계</dt>
        <dd className="border-t border-border pt-2 text-right font-semibold tabular-nums text-foreground">
          <Count value={report.bots} unit="회" />
        </dd>
        <dd className="w-14 border-t border-border pt-2 text-right text-xs tabular-nums text-muted-foreground">{share(report.bots)}</dd>
      </dl>
    </Group>
  );
}
