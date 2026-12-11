import { prisma } from "@/lib/db/prisma";
import { SEARCH_TERM_RETENTION_DAYS } from "@/lib/retention/policy";
import { MIN_TERM_COUNT, SEARCH_BOARDS, SEARCH_DEMAND_PREFIX, SEARCH_TERM_PREFIX, STORED_PREFIX, type SearchBoard } from "./searchTerm";

// Read side of 검색어·미충족 수요 (lib/metrics/searchTerm.ts) for the
// admin statistics views. Only terms named by at least MIN_TERM_COUNT
// searches over the range leave this module -- the threshold is applied
// here, not left to a view. Typed queries over MetricDaily only; a missing
// table or an unreachable DB reads as not measured.

export type BoardDemand = { board: SearchBoard; searches: number; zero: number; skipped: number; overflow: number; zeroRate: number | null };
export type TermDemand = { board: SearchBoard; term: string; searches: number; zero: number; zeroRate: number };
export type SearchDemandReport = {
  since: string | null; // first day with search counters (null: not measured yet)
  termsFrom: string | null; // first day whose term totals are still kept in the range
  boards: BoardDemand[];
  terms: TermDemand[]; // most searched first (searches >= MIN_TERM_COUNT)
  unmet: TermDemand[]; // most unfiltered misses first (zero >= MIN_TERM_COUNT)
  hidden: number; // distinct terms left out by the threshold
};

const TERM_RE = /^search\.term\.v1\.(lost|found|all)\.([nz])\.([^\n]+)$/u;
const BOARD_RE = /^search\.demand\.v1\.(lost|found|all)\.(all|zero|skip|overflow)$/u;
const strip = (metric: string) => (metric.startsWith(STORED_PREFIX) ? metric.slice(STORED_PREFIX.length) : metric);

export function searchDemandReportOf(
  totals: Iterable<[string, number]>,
  { since = null, termsFrom = null, limit = 50 }: { since?: string | null; termsFrom?: string | null; limit?: number } = {},
): SearchDemandReport {
  const boards = new Map<SearchBoard, BoardDemand>(
    SEARCH_BOARDS.map((board) => [board, { board, searches: 0, zero: 0, skipped: 0, overflow: 0, zeroRate: null }]),
  );
  const terms = new Map<string, TermDemand>();
  for (const [stored, raw] of totals) {
    const n = Math.max(0, Number(raw) || 0);
    if (!n) continue;
    const metric = strip(stored);
    let m: RegExpExecArray | null;
    if ((m = BOARD_RE.exec(metric))) {
      const b = boards.get(m[1] as SearchBoard)!;
      if (m[2] === "all") b.searches += n;
      else if (m[2] === "zero") b.zero += n;
      else if (m[2] === "skip") b.skipped += n;
      else b.overflow += n;
    } else if ((m = TERM_RE.exec(metric))) {
      const key = `${m[1]}\u0000${m[3]}`;
      const t = terms.get(key) ?? { board: m[1] as SearchBoard, term: m[3], searches: 0, zero: 0, zeroRate: 0 };
      if (m[2] === "n") t.searches += n;
      else t.zero += n;
      terms.set(key, t);
    }
  }
  for (const b of boards.values()) b.zeroRate = b.searches ? b.zero / b.searches : null;
  const all = [...terms.values()].map((t) => ({ ...t, zero: Math.min(t.zero, t.searches), zeroRate: t.searches ? Math.min(t.zero, t.searches) / t.searches : 0 }));
  const shown = all.filter((t) => t.searches >= MIN_TERM_COUNT);
  const byName = (a: TermDemand, b: TermDemand) => a.board.localeCompare(b.board) || a.term.localeCompare(b.term);
  return {
    since,
    termsFrom,
    boards: [...boards.values()],
    terms: [...shown].sort((a, b) => b.searches - a.searches || byName(a, b)).slice(0, limit),
    unmet: shown.filter((t) => t.zero >= MIN_TERM_COUNT).sort((a, b) => b.zero - a.zero || b.zeroRate - a.zeroRate || byName(a, b)).slice(0, limit),
    hidden: all.length - shown.length,
  };
}

const dateOf = (day: string) => new Date(`${day}T00:00:00Z`);
const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const addDays = (day: string, n: number) => dayOf(new Date(dateOf(day).getTime() + n * 86_400_000));

// `from` inclusive, `until` exclusive (KST days); `today` for the retention
// cut-off (term totals before it are already deleted or about to be).
export async function loadSearchDemand(from: string, until: string, today: string): Promise<SearchDemandReport> {
  try {
    const first = await prisma.metricDaily.findFirst({
      where: { metric: { startsWith: STORED_PREFIX + SEARCH_DEMAND_PREFIX } },
      orderBy: { day: "asc" },
      select: { day: true },
    });
    const since = first ? dayOf(first.day) : null;
    if (!since || since >= until) return searchDemandReportOf([], { since });
    const kept = addDays(today, -SEARCH_TERM_RETENTION_DAYS);
    const termsFrom = [from, since, kept].sort().at(-1)!;
    const range = (start: string) => ({ gte: dateOf(start), lt: dateOf(until) });
    const [boardRows, termRows] = await Promise.all([
      prisma.metricDaily.groupBy({
        by: ["metric"],
        where: { day: range(from), metric: { startsWith: STORED_PREFIX + SEARCH_DEMAND_PREFIX } },
        _sum: { value: true },
      }),
      termsFrom < until
        ? prisma.metricDaily.groupBy({
            by: ["metric"],
            where: { day: range(termsFrom), metric: { startsWith: STORED_PREFIX + SEARCH_TERM_PREFIX } },
            _sum: { value: true },
          })
        : Promise.resolve([]),
    ]);
    const totals = [...boardRows, ...termRows].map((r): [string, number] => [r.metric, r._sum.value ?? 0]);
    return searchDemandReportOf(totals, { since, termsFrom: termsFrom < until ? termsFrom : null });
  } catch {
    return searchDemandReportOf([]);
  }
}
