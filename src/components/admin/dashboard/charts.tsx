import { fmt, State } from "@/components/admin/dashboard/primitives";
import { MIN_RATE_SAMPLE, percent } from "@/lib/metrics/dashboardMeasure";
import { FUNNEL_STEP_LABELS, type FunnelColumn } from "@/lib/metrics/postFunnelReport";
import type { ScreenFlow } from "@/lib/metrics/transitions";
import { PAGE_KIND_LABELS, type PageKind } from "@/lib/metrics/visits";

// Charts made for the dashboard's own questions (HTML/CSS, server-rendered,
// like StatsCharts.tsx). Text always wears the text inks; a coloured mark
// beside it carries identity. Every chart keeps its numbers readable as text
// (no hover needed on a phone) and has a table elsewhere in the area.

// ---------- 게시글 등록 전환: one funnel per board × entry state ----------

export const FUNNEL_COLUMN_LABELS: Record<string, string> = {
  "lost.guest": "분실물 · 비로그인으로 작성 시작",
  "lost.member": "분실물 · 로그인 상태로 작성 시작",
  "found.guest": "습득물 · 비로그인으로 작성 시작",
  "found.member": "습득물 · 로그인 상태로 작성 시작",
};

// Where the biggest loss of a column is, in one line -- only when the column
// has enough attempts for the share to mean something.
export function biggestDropLine(column: FunnelColumn): string | null {
  const entered = column.stages[0]?.count ?? 0;
  const stage = column.stages.find((s) => s.step === column.biggestDrop);
  if (!stage || !stage.previous || stage.drop === null || entered < MIN_RATE_SAMPLE) return null;
  const base = stage.drop + stage.count;
  return `${FUNNEL_COLUMN_LABELS[`${column.board}.${column.cohort}`]}: ${FUNNEL_STEP_LABELS[stage.previous]} → ${FUNNEL_STEP_LABELS[stage.step]}에서 ${fmt(stage.drop)}건 중단(${base ? percent(stage.drop / base) : "-"})`;
}

export function FunnelChart({ column, measured }: { column: FunnelColumn; measured: boolean }) {
  const key = `${column.board}.${column.cohort}`;
  const entered = column.stages[0]?.count ?? 0;
  const enough = entered >= MIN_RATE_SAMPLE;
  return (
    <figure className="flex min-w-0 flex-col gap-3" aria-label={FUNNEL_COLUMN_LABELS[key]}>
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
        <span className="text-sm font-medium text-foreground">{FUNNEL_COLUMN_LABELS[key]}</span>
        {!measured ? (
          <State kind="unmeasured" />
        ) : entered === 0 ? (
          <State kind="none" text="진입 0건" />
        ) : (
          !enough && <State kind="small" text={`진입 ${fmt(entered)}건 · 비율 생략`} />
        )}
      </figcaption>
      {measured && entered > 0 && (
        <ol className="flex flex-col gap-2.5">
          {column.stages.map((s) => {
            const share = entered ? s.count / entered : 0;
            const worst = enough && column.biggestDrop === s.step;
            return (
              <li key={s.step} className="grid grid-cols-[6.5rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 text-xs sm:grid-cols-[7.5rem_minmax(0,1fr)_auto]">
                <span className="text-foreground">{FUNNEL_STEP_LABELS[s.step]}</span>
                <span className="h-2.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                  {s.count > 0 && <span className="block h-full min-w-1 rounded-full bg-chart-1" style={{ width: `${Math.min(100, share * 100)}%` }} />}
                </span>
                <span className="text-right tabular-nums">
                  <b className="font-semibold text-foreground">{fmt(s.count)}</b>
                  {enough && <span className="ml-1.5 inline-block min-w-[2.6rem] text-muted-foreground">{percent(share)}</span>}
                </span>
                {s.previous && (enough || s.excluded > 0) && (
                  <span className="col-start-2 col-end-4 text-[11px] text-muted-foreground">
                    {enough && s.rate !== null && <>이전 단계의 {percent(s.rate)} · 중단 {fmt(s.drop ?? 0)}건</>}
                    {s.excluded > 0 && <>{enough ? " · " : ""}집계 제외 계정으로 로그인 {fmt(s.excluded)}건</>}
                    {worst && <b className="ml-1.5 font-semibold text-foreground">· 가장 큰 중단</b>}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </figure>
  );
}

// ---------- 화면 이동: where each screen's visitors went next ----------

// A screen keeps its colour wherever it appears (color follows the entity).
const KIND_TONE: Partial<Record<PageKind, string>> = {
  home: "bg-chart-1",
  lost: "bg-chart-2",
  found: "bg-chart-3",
  post: "bg-chart-5",
  search: "bg-chart-6",
  write: "bg-chart-7",
  chat: "bg-chart-8",
};
const toneOf = (kind: PageKind | "other-next") => (kind === "other-next" ? "bg-chart-4" : (KIND_TONE[kind] ?? "bg-chart-4"));
const EXIT_TONE = "bg-muted-foreground/30";

type Segment = { key: string; label: string; share: number; count: number; tone: string };

export function flowSegments(screen: ScreenFlow): Segment[] {
  const total = screen.outbound + screen.exits;
  if (!total) return [];
  const known = screen.next.reduce((a, n) => a + n.count, 0);
  const rest = Math.max(0, screen.outbound - known);
  return [
    ...screen.next.map((n) => ({ key: n.to, label: PAGE_KIND_LABELS[n.to], share: n.share, count: n.count, tone: toneOf(KIND_TONE[n.to] ? n.to : "other-next") })),
    ...(rest > 0 ? [{ key: "rest", label: "그 밖의 화면", share: rest / total, count: rest, tone: toneOf("other-next") }] : []),
    { key: "exit", label: "방문 종료", share: screen.exits / total, count: screen.exits, tone: EXIT_TONE },
  ].filter((s) => s.count > 0);
}

export function FlowRows({ screens }: { screens: ScreenFlow[] }) {
  return (
    <ul className="flex flex-col gap-4">
      {screens.map((screen) => {
        const total = screen.outbound + screen.exits;
        const segments = flowSegments(screen);
        const enough = total >= MIN_RATE_SAMPLE;
        return (
          <li key={screen.kind} className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-xs">
              <span className="text-sm font-medium text-foreground">{PAGE_KIND_LABELS[screen.kind]}</span>
              <span className="tabular-nums text-muted-foreground">
                방문 시작 {fmt(screen.entries)} · 다른 화면에서 {fmt(screen.inbound)} · 다음 행동 {fmt(total)}회
              </span>
            </div>
            {total === 0 ? (
              <span className="text-xs text-muted-foreground">다음 행동 기록 없음</span>
            ) : (
              <>
                <div className={`flex h-3 gap-0.5 overflow-hidden rounded-full ${enough ? "" : "opacity-60"}`} role="img" aria-label={`${PAGE_KIND_LABELS[screen.kind]} 다음: ${segments.map((s) => `${s.label} ${fmt(s.count)}회`).join(", ")}`}>
                  {segments.map((s) => (
                    <span key={s.key} title={`${s.label} ${fmt(s.count)}회${enough ? ` (${percent(s.share)})` : ""}`} className={`h-full min-w-1 first:rounded-l-full last:rounded-r-full ${s.tone}`} style={{ width: `${s.share * 100}%` }} />
                  ))}
                </div>
                <p className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                  {segments.map((s) => (
                    <span key={s.key} className="inline-flex items-center gap-1">
                      <span aria-hidden className={`inline-block size-2 rounded-[2px] ${s.tone}`} />
                      {s.label} <b className="font-semibold tabular-nums text-foreground">{enough ? percent(s.share) : `${fmt(s.count)}회`}</b>
                    </span>
                  ))}
                  {!enough && <span>· 표본 부족이라 비율 생략</span>}
                </p>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

// ---------- 순위 막대 (검색 낱말 등) ----------

export type RankRow = { key: string; label: string; sub?: string; value: number; extra?: string };
export function RankList({ rows, unit = "회", empty, tone = "bg-chart-1" }: { rows: RankRow[]; unit?: string; empty: string; tone?: string }) {
  if (!rows.length) return <p className="text-xs text-muted-foreground">{empty}</p>;
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ol className="flex flex-col gap-2">
      {rows.map((r, i) => (
        <li key={r.key} className="grid grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 text-xs">
          <span className="text-right tabular-nums text-muted-foreground">{i + 1}</span>
          <span className="min-w-0 truncate text-foreground">
            {r.label}
            {r.sub && <span className="ml-1.5 text-muted-foreground">{r.sub}</span>}
          </span>
          <span className="text-right tabular-nums">
            <b className="font-semibold text-foreground">
              {fmt(r.value)}
              {unit}
            </b>
            {r.extra && <span className="ml-1.5 text-muted-foreground">{r.extra}</span>}
          </span>
          <span className="col-start-2 col-end-4 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
            {r.value > 0 && <span className={`block h-full min-w-1 rounded-full ${tone}`} style={{ width: `${(r.value / max) * 100}%` }} />}
          </span>
        </li>
      ))}
    </ol>
  );
}

// ---------- 두 값 비교 막대 (캠퍼스별 분실·습득 등) ----------

export function PairBars({ rows, labels, unit = "건" }: { rows: { key: string; label: string; a: number; b: number }[]; labels: [string, string]; unit?: string }) {
  const max = Math.max(1, ...rows.flatMap((r) => [r.a, r.b]));
  return (
    <div className="flex flex-col gap-3">
      <p className="flex gap-3 text-[11px] text-muted-foreground">
        {labels.map((label, i) => (
          <span key={label} className="inline-flex items-center gap-1">
            <span aria-hidden className={`inline-block size-2 rounded-[2px] ${i ? "bg-chart-2" : "bg-chart-1"}`} />
            {label}
          </span>
        ))}
      </p>
      <ul className="flex flex-col gap-3">
        {rows.map((r) => (
          <li key={r.key} className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-x-3 text-xs">
            <span className="text-foreground">{r.label}</span>
            <span className="flex flex-col gap-1">
              {([r.a, r.b] as const).map((v, i) => (
                <span key={i} className="flex items-center gap-2">
                  <span className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden>
                    {v > 0 && <span className={`block h-full min-w-1 rounded-full ${i ? "bg-chart-2" : "bg-chart-1"}`} style={{ width: `${(v / max) * 100}%` }} />}
                  </span>
                  <span className="w-14 shrink-0 text-right tabular-nums text-foreground">
                    <span className="sr-only">{labels[i]} </span>
                    {fmt(v)}
                    {unit}
                  </span>
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
