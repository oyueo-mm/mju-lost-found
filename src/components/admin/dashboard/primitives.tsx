import type { ReactNode } from "react";

import { Sparkline } from "@/components/admin/StatsCharts";
import { HelpTip } from "@/components/admin/dashboard/HelpTip";
import { deltaText, rateText, type Delta, type Rate } from "@/lib/metrics/dashboardMeasure";

// Building blocks of the 운영 통계 dashboard. One visual language for all
// eight areas: an area is a titled band (no box around it), a group inside it
// a sub-heading, and figures sit in quiet tiles without borders. Long counting
// rules go behind a HelpTip; the screen shows what a number means.

export const fmt = (n: number) => n.toLocaleString("ko-KR");

// An area of the dashboard and an entry of the table of contents (level 1).
export function Area({
  id,
  index,
  title,
  summary,
  help,
  actions,
  children,
}: {
  id: string;
  index: number;
  title: string;
  summary?: ReactNode;
  help?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      data-stats-section={title}
      data-stats-level="1"
      tabIndex={-1}
      aria-labelledby={`${id}-title`}
      className="flex scroll-mt-[calc(var(--header-height)+4rem)] flex-col gap-6 border-t border-border pt-8 focus:outline-none xl:scroll-mt-[calc(var(--header-height)+1rem)]"
    >
      <header className="flex flex-col gap-1.5">
        <div className="flex items-start justify-between gap-3">
          <h2 id={`${id}-title`} className="flex items-baseline gap-2.5 text-lg font-semibold tracking-tight text-foreground">
            <span className="text-xs font-medium tabular-nums text-muted-foreground" aria-hidden>
              {String(index).padStart(2, "0")}
            </span>
            {title}
          </h2>
          <div className="flex shrink-0 items-center gap-1">
            {actions}
            {help && <HelpTip label={title}>{help}</HelpTip>}
          </div>
        </div>
        {summary && <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">{summary}</p>}
      </header>
      {children}
    </section>
  );
}

// A group inside an area. With an id it is also a level-2 entry of the
// table of contents (shown under its area).
export function Group({
  id,
  title,
  note,
  help,
  children,
  className = "",
}: {
  id?: string;
  title: string;
  note?: ReactNode;
  help?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      id={id}
      data-stats-section={id ? title : undefined}
      data-stats-level={id ? "2" : undefined}
      tabIndex={id ? -1 : undefined}
      className={`flex min-w-0 scroll-mt-[calc(var(--header-height)+4rem)] flex-col gap-3 focus:outline-none xl:scroll-mt-[calc(var(--header-height)+1rem)] ${className}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
          {note && <p className="text-xs leading-relaxed text-muted-foreground">{note}</p>}
        </div>
        {help && <HelpTip label={title}>{help}</HelpTip>}
      </div>
      {children}
    </div>
  );
}

// 미측정 / 집계 제외 / 표본 부족 / 진행 중: a state, never a number.
export type StateKind = "unmeasured" | "excluded" | "small" | "progress" | "none";
const STATE_TEXT: Record<StateKind, string> = { unmeasured: "미측정", excluded: "집계 제외", small: "표본 부족", progress: "진행 중", none: "기록 없음" };
export function State({ kind, text, className = "" }: { kind: StateKind; text?: string; className?: string }) {
  return (
    <span
      data-state={kind}
      className={`inline-flex items-center gap-1 rounded-md border border-dashed border-border px-1.5 py-0.5 text-xs font-medium text-muted-foreground ${className}`}
    >
      {text ?? STATE_TEXT[kind]}
    </span>
  );
}

// A count: 미측정 (null) and 0 look different from any other number.
export function Count({ value, unit = "" }: { value: number | null; unit?: string }) {
  if (value === null) return <State kind="unmeasured" />;
  const unitMark = unit && <span className="ml-0.5 text-[0.6em] font-medium text-muted-foreground">{unit}</span>;
  // A zero is a real count, only quieter: same unit treatment as any other number.
  if (value === 0) return <span className="text-muted-foreground">0{unitMark}</span>;
  return (
    <>
      {fmt(value)}
      {unitMark}
    </>
  );
}

// A rate, with its sample size when it is too small to read as one.
export function RateValue({ rate, digits = 0 }: { rate: Rate; digits?: number }) {
  if (rate.kind === "unmeasured") return <State kind="unmeasured" />;
  if (rate.kind === "small") return <State kind="small" text={`표본 부족 (${fmt(rate.n)}/${fmt(rate.d)})`} />;
  if (rate.kind === "empty") return <span className="text-muted-foreground">-</span>;
  return <>{rateText(rate, digits)}</>;
}

export function DeltaNote({ delta, basis, unit = "" }: { delta: Delta; basis: string; unit?: string }) {
  const arrow = delta.kind === "percent" || delta.kind === "count" || delta.kind === "new" ? (delta.diff > 0 ? "▲" : "▼") : null;
  return (
    <span className="text-xs tabular-nums text-muted-foreground">
      {arrow && (
        <span aria-hidden className="mr-0.5 text-[0.7em]">
          {arrow}
        </span>
      )}
      <span className={arrow ? "font-medium text-foreground" : ""}>{deltaText(delta, unit)}</span> <span>{basis}</span>
    </span>
  );
}

// One figure tile. `trend`: the period's series as a sparkline.
export function Kpi({
  label,
  value,
  delta,
  note,
  trend,
  help,
  emphasis = false,
}: {
  label: string;
  value: ReactNode;
  delta?: ReactNode;
  note?: ReactNode;
  trend?: (number | null)[];
  help?: ReactNode;
  emphasis?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-card bg-muted/45 p-3.5 dark:bg-muted/30">
      <div className="flex items-start justify-between gap-1">
        <span className="pt-1 text-xs font-medium text-muted-foreground">{label}</span>
        {help && (
          <span className="-mr-1.5 -mt-0.5">
            <HelpTip label={label}>{help}</HelpTip>
          </span>
        )}
      </div>
      <span className={`font-semibold tabular-nums tracking-tight text-foreground ${emphasis ? "text-[1.7rem] leading-tight" : "text-xl"}`}>{value}</span>
      {delta}
      {note && <span className="text-[11px] leading-snug text-muted-foreground">{note}</span>}
      {trend && <Sparkline values={trend} />}
    </div>
  );
}

export function KpiGrid({ children, columns = "lg:grid-cols-4" }: { children: ReactNode; columns?: string }) {
  return <div className={`grid grid-cols-2 gap-2.5 md:grid-cols-3 ${columns}`}>{children}</div>;
}

// A short status line inside an area: not an alert, a fact to keep in mind.
export function Note({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "warning" }) {
  return (
    <p
      className={`rounded-card px-3 py-2 text-xs leading-relaxed ${tone === "warning" ? "border border-warning/40 bg-warning-muted text-foreground" : "bg-muted/45 text-muted-foreground dark:bg-muted/30"}`}
    >
      {children}
    </p>
  );
}

// "자세히" for tables and secondary charts: closed by default.
export function Reveal({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="group/reveal">
      <summary className="inline-flex w-fit cursor-pointer list-none items-center gap-1 rounded-md text-xs font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 [&::-webkit-details-marker]:hidden">
        <span aria-hidden className="inline-block transition-transform group-open/reveal:rotate-90">
          ›
        </span>
        {label}
      </summary>
      <div className="mt-3 flex flex-col gap-4">{children}</div>
    </details>
  );
}
