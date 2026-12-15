import { prisma } from "@/lib/db/prisma";
import { FUNNEL_PREFIX, funnelReportOf, type FunnelColumn } from "./postFunnelReport";
import { STEP_PREFIX, STORED_PREFIX, transitionReportOf, type TransitionReport } from "./transitions";

// Read side of 화면 이동 and 게시글 등록 전환 (step to step) for the admin
// statistics views. Typed queries over MetricDaily only (sums of counters
// by name); a missing table or an unreachable DB reads as "not measured".
// `from` inclusive, `until` exclusive, both KST "YYYY-MM-DD".

const dateOf = (day: string) => new Date(`${day}T00:00:00Z`);
const dayOf = (date: Date) => date.toISOString().slice(0, 10);

async function sums(prefixes: string[], from: string, until: string): Promise<[string, number][]> {
  const rows = await prisma.metricDaily.groupBy({
    by: ["metric"],
    where: { day: { gte: dateOf(from), lt: dateOf(until) }, OR: prefixes.map((p) => ({ metric: { startsWith: p } })) },
    _sum: { value: true },
  });
  return rows.map((r) => [r.metric, r._sum.value ?? 0]);
}

// Entries and end screens are read only from the first day with steps, so
// every screen's numbers cover the same days.
export async function loadTransitions(from: string, until: string): Promise<TransitionReport> {
  try {
    const first = await prisma.metricDaily.findFirst({
      where: { metric: { startsWith: STORED_PREFIX + STEP_PREFIX } },
      orderBy: { day: "asc" },
      select: { day: true },
    });
    const since = first ? dayOf(first.day) : null;
    if (!since || since >= until) return transitionReportOf([], since);
    const start = since > from ? since : from;
    const totals = await sums(
      [STORED_PREFIX + STEP_PREFIX, `${STORED_PREFIX}visit.start.page.`, `${STORED_PREFIX}visit.flow.exit.`],
      start,
      until,
    );
    return transitionReportOf(totals, since);
  } catch {
    return transitionReportOf([], null);
  }
}

export async function loadFunnelSteps(from: string, until: string): Promise<FunnelColumn[]> {
  try {
    return funnelReportOf(await sums([FUNNEL_PREFIX], from, until));
  } catch {
    return funnelReportOf([]);
  }
}
