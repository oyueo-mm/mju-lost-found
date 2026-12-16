import { Count, fmt, Group, Kpi, KpiGrid, Note, RateValue, Reveal, State } from "@/components/admin/dashboard/primitives";
import { rateOf } from "@/lib/metrics/dashboardMeasure";
import { COHORT_MAX_POSTS, COHORT_MIN_TIME_SAMPLE, durationText, type CohortGroupKey, type CohortStats, type ReturnCohorts } from "@/lib/metrics/returnCohort";

// 반환 코호트 (R-1) inside 물품 반환·기관 운영: of the posts registered in the
// period, how many were marked done and how long it took. Every figure comes
// from lib/metrics/returnCohort.ts (aggregates only).

const GROUP_LABELS: Record<Exclude<CohortGroupKey, `campus:${string}`>, string> = {
  lost: "분실물",
  found: "습득물 전체",
  found_custody: "습득물 · 기관 보관",
  found_self: "습득물 · 작성자 보관",
};
const groupLabel = (key: CohortGroupKey) => (key.startsWith("campus:") ? key.slice("campus:".length) : GROUP_LABELS[key as keyof typeof GROUP_LABELS]);

function Duration({ hours, times }: { hours: number | null; times: number }) {
  if (hours !== null) return <>{durationText(hours)}</>;
  if (times === 0) return <span className="text-muted-foreground">-</span>;
  return <State kind="small" text={`표본 부족 (${fmt(times)}건)`} />;
}

// A within-N rate: a cohort too young to tell is 진행 중, not 0%.
function Within({ rate }: { rate: { n: number; d: number } }) {
  if (rate.d === 0) return <State kind="progress" />;
  return <RateValue rate={rateOf(rate.n, rate.d)} />;
}

function Row({ label, s }: { label: string; s: CohortStats }) {
  return (
    <tr className="border-t border-border text-foreground">
      <th className="py-1.5 pr-3 text-left font-normal">{label}</th>
      <td className="py-1.5 pr-3 text-right">{fmt(s.posts)}</td>
      <td className="py-1.5 pr-3 text-right">{fmt(s.done)}</td>
      <td className="py-1.5 pr-3 text-right"><Within rate={s.within7} /></td>
      <td className="py-1.5 pr-3 text-right"><Within rate={s.within30} /></td>
      <td className="py-1.5 pr-3 text-right"><Duration hours={s.medianHours} times={s.times} /></td>
      <td className="py-1.5 text-right"><Duration hours={s.p75Hours} times={s.times} /></td>
    </tr>
  );
}

function CohortTable({ caption, first, rows }: { caption: string; first: string; rows: { label: string; s: CohortStats }[] }) {
  return (
    <div tabIndex={0} className="overflow-x-auto rounded focus-visible:outline-2 focus-visible:outline-primary">
      <table className="w-full min-w-[560px] whitespace-nowrap text-xs tabular-nums">
        <caption className="mb-1 text-left text-xs font-semibold text-foreground">{caption}</caption>
        <thead className="text-muted-foreground">
          <tr>
            <th className="py-1.5 pr-3 text-left font-medium">{first}</th>
            <th className="py-1.5 pr-3 text-right font-medium">등록</th>
            <th className="py-1.5 pr-3 text-right font-medium">완료 표시</th>
            <th className="py-1.5 pr-3 text-right font-medium">7일 내</th>
            <th className="py-1.5 pr-3 text-right font-medium">30일 내</th>
            <th className="py-1.5 pr-3 text-right font-medium">중앙값</th>
            <th className="py-1.5 text-right font-medium">p75</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <Row key={r.label} label={r.label} s={r.s} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ReturnCohortView({ cohorts, historySince }: { cohorts: ReturnCohorts | null; historySince: string }) {
  const t = cohorts?.total;
  return (
    <Group
      id="stats-return-cohort"
      title="반환 코호트 (등록 기준)"
      note="이 기간에 등록된 모든 게시글(운영 측 등록 포함)이 완료 표시까지 간 비율과 걸린 시간입니다."
      help={
        <ul>
          <li>이 기간에 <b>등록된</b> 글을 묶어 지금까지의 상태를 봅니다. 운영 측(관리자·기관)이 등록한 글과 임시 숨김 중인 글을 포함하고 삭제된 글은 뺍니다. 그래서 여기 &lsquo;등록&rsquo;은 일반 사용자 글만 세는 &lsquo;게시글 등록·전환&rsquo; 영역의 등록 수와 다릅니다.</li>
          <li>완료 표시는 작성자나 기관이 바꾼 상태이며 실제 반환 확인이 아닙니다. 되돌린 글은 완료로 세지 않습니다. 완료 시각은 상태가 실제로 완료로 바뀐 기록만 씁니다(완료된 글의 보관 정보 수정·기관 처리는 완료 시각이 아님).</li>
          <li><b>7일·30일 내</b>: 등록 후 그 기간이 지난 글 중 그 안에 처음 완료 표시된 비율입니다. 아직 기간이 지나지 않은 글만 있으면 진행 중으로 보입니다.</li>
          <li><b>중앙값·p75</b>: 등록부터 처음 완료 표시까지 걸린 시간입니다. 완료 시각이 {COHORT_MIN_TIME_SAMPLE}건 미만이면 표본 부족으로 보입니다.</li>
          <li>상태 변경 이력은 {historySince}부터 있습니다. 그 전에 완료된 글은 완료 수에는 들어가지만 걸린 시간과 7일·30일 비율에서는 빠집니다.</li>
          <li>기관 보관은 지금 기관이 보관 중으로 기록된 습득물입니다(등록 당시가 아니라 현재 기준).</li>
        </ul>
      }
    >
      {!cohorts || !t ? (
        <Note>반환 코호트를 읽지 못했습니다. 잠시 후 다시 조회해 주세요.</Note>
      ) : t.posts === 0 ? (
        <Note>이 기간에 등록된 게시글이 없습니다.</Note>
      ) : (
        <>
          {cohorts.truncated && <Note tone="warning">조회 기간의 게시글이 너무 많아 오래된 글부터 게시판별 {fmt(COHORT_MAX_POSTS)}건까지만 셌습니다. 기간을 줄여 조회해 주세요.</Note>}
          <KpiGrid>
            <Kpi label="7일 내 완료 표시" value={<Within rate={t.within7} />} note={t.within7.d ? `${fmt(t.within7.n)}건 / 7일 지난 글 ${fmt(t.within7.d)}건` : "등록 후 7일이 지난 글 없음"} />
            <Kpi label="30일 내 완료 표시" value={<Within rate={t.within30} />} note={t.within30.d ? `${fmt(t.within30.n)}건 / 30일 지난 글 ${fmt(t.within30.d)}건` : "등록 후 30일이 지난 글 없음"} />
            <Kpi label="완료까지 중앙값" value={<Duration hours={t.medianHours} times={t.times} />} note={`완료 시각을 아는 글 ${fmt(t.times)}건`} />
            <Kpi label="지금까지 완료 표시" value={<Count value={t.done} unit="건" />} note={`등록 ${fmt(t.posts)}건${t.timeUnknown ? ` · 완료 시각 미상 ${fmt(t.timeUnknown)}건` : ""}`} />
          </KpiGrid>
          <CohortTable caption="구분별" first="구분" rows={cohorts.groups.map((g) => ({ label: groupLabel(g.key), s: g }))} />
          <Reveal label="등록 주별 코호트">
            <CohortTable caption="등록 주별 (월요일 시작, KST)" first="등록 주" rows={cohorts.weeks.map((w) => ({ label: `${w.week} 주`, s: w }))} />
          </Reveal>
        </>
      )}
    </Group>
  );
}
