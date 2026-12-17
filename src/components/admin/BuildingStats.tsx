import type { CategoryBasis, CategoryScope } from "@/lib/metrics/categories";
import { OTHER_PLACE, UNKNOWN_PLACE, type BuildingReport } from "@/lib/metrics/buildings";
import { More, Section } from "@/components/admin/StatsBlocks";

// 운영 통계 > 건물별 현황(N-3). 카테고리별 현황의 기준 스위치(cb)를 따른다.
// 캠퍼스마다 건물별 분실물·습득물 건수(lib/metrics/buildings.ts). 장소 원문은
// 보이지 않는다.

const fmt = (n: number) => n.toLocaleString("ko-KR");
const TOP = 8;

function Bar({ value, max, tone, label }: { value: number; max: number; tone: "bg-chart-1" | "bg-chart-2"; label: string }) {
  return (
    <div className="flex items-center gap-2">
      <div className="h-2.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden>
        {value > 0 && <div className={`h-full min-w-1 rounded-full ${tone}`} style={{ width: `${(value / max) * 100}%` }} />}
      </div>
      <span className="w-10 shrink-0 text-right text-[11px] tabular-nums text-foreground">
        <span className="sr-only">{label} </span>
        {fmt(value)}
      </span>
    </div>
  );
}

export function BuildingStats({ report, scope, basis, periodLabel }: { report: BuildingReport | undefined; scope: CategoryScope; basis: CategoryBasis; periodLabel: string }) {
  if (!report) return null;
  const campuses = report[basis][scope];
  const whenText = basis === "period" ? `${periodLabel}에 등록된` : "지금까지 등록되어 남아 있는";

  return (
    <div data-building-stats className="mt-6">
      <Section
        plain
        title="건물별 현황"
        description={
          <p>
            {whenText} 분실물·습득물을 캠퍼스 공식 장소 목록의 건물로 나눴습니다. 목록 건물로 읽을 수 없는 장소는 &lsquo;{OTHER_PLACE}&rsquo;, 장소를 모르는 글은 &lsquo;{UNKNOWN_PLACE}&rsquo;에 셉니다. 집계 범위와 기준은 위 카테고리별 현황의 스위치를 따릅니다.
          </p>
        }
      >
        <div className="grid gap-6 lg:grid-cols-2">
          {campuses.map((c) => {
            const max = Math.max(1, ...c.rows.flatMap((r) => [r.lost, r.found]));
            const named = c.rows.filter((r) => r.building !== OTHER_PLACE && r.building !== UNKNOWN_PLACE);
            const top = [...named.slice(0, TOP), ...c.rows.filter((r) => !named.includes(r))];
            return (
              <div key={c.campus} className="flex min-w-0 flex-col gap-2">
                <h4 className="text-xs font-semibold text-foreground">
                  {c.campus} <span className="font-normal text-muted-foreground">분실물 {fmt(c.lost)}건 · 습득물 {fmt(c.found)}건</span>
                </h4>
                {c.rows.length === 0 ? (
                  <p className="text-xs text-muted-foreground">등록된 게시글이 없습니다.</p>
                ) : (
                  <ul className="flex flex-col gap-2.5" aria-label={`${c.campus} 건물별 분실물·습득물`}>
                    {top.map((r) => (
                      <li key={r.building} className="grid grid-cols-[minmax(4.5rem,8rem)_1fr] items-center gap-x-3 text-xs">
                        <span className="break-keep text-foreground [overflow-wrap:anywhere]">{r.building}</span>
                        <div className="flex min-w-0 flex-col gap-1">
                          <Bar value={r.lost} max={max} tone="bg-chart-1" label="분실물" />
                          <Bar value={r.found} max={max} tone="bg-chart-2" label="습득물" />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                {named.length > TOP && (
                  <More label={`나머지 건물 ${named.length - TOP}곳 보기`}>
                    <ul className="flex flex-col gap-1 text-xs tabular-nums">
                      {named.slice(TOP).map((r) => (
                        <li key={r.building} className="flex justify-between gap-3">
                          <span className="break-keep">{r.building}</span>
                          <span className="text-muted-foreground">분실 {fmt(r.lost)} · 습득 {fmt(r.found)}</span>
                        </li>
                      ))}
                    </ul>
                  </More>
                )}
              </div>
            );
          })}
        </div>
      </Section>
    </div>
  );
}
