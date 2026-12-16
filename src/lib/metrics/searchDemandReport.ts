import { prisma } from "@/lib/db/prisma";
import { SEARCH_TERM_RETENTION_DAYS } from "@/lib/retention/policy";
import { isVocabularyTerm, MIN_TERM_COUNT, SEARCH_BOARDS, SEARCH_DEMAND_PREFIX, SEARCH_TERM_PREFIX, STORED_PREFIX, type SearchBoard } from "./searchTerm";

// Read side of 검색어 통계 (lib/metrics/searchTerm.ts) for the admin
// statistics views. Only terms named by at least MIN_TERM_COUNT searches
// over the range leave this module, and only terms made of vocabulary words
// -- both applied here, not left to a view. Typed queries over MetricDaily
// only; a missing table or an unreachable DB reads as not measured.

export type BoardDemand = {
  board: SearchBoard;
  searches: number; // every counted search
  zero: number; // of those, found nothing without a narrowing filter
  zeroRate: number | null; // zero / searches (null: no searches)
  partial: number; // searches counted under a term after other words were dropped
  other: number; // searches with no vocabulary word: no text kept
  otherZero: number; // of those, found nothing without a narrowing filter
  overflow: number; // past an instance's daily limit of new terms
};
export type TermDemand = {
  board: SearchBoard;
  term: string; // vocabulary words, canonical form ("검정 지갑")
  searches: number; // exact + searches reduced to the term
  exact: number; // searches made only of the term's words
  zero: number; // of the exact ones, found nothing without a narrowing filter
  zeroRate: number | null; // zero / exact (null: no exact searches)
};
export type SearchDemandReport = {
  since: string | null; // first day with search counters (null: not measured yet)
  termsFrom: string | null; // first day whose term totals are still kept in the range
  boards: BoardDemand[];
  terms: TermDemand[]; // most searched first (searches >= MIN_TERM_COUNT)
  unmet: TermDemand[]; // most unfiltered misses first (zero >= MIN_TERM_COUNT)
  hidden: number; // distinct terms left out by the threshold
};

const TERM_RE = /^search\.term\.v1\.(lost|found|all)\.([npz])\.([^\n]+)$/u;
const BOARD_RE = /^search\.demand\.v1\.(lost|found|all)\.(all|zero|partial|other|otherzero|overflow)$/u;
const strip = (metric: string) => (metric.startsWith(STORED_PREFIX) ? metric.slice(STORED_PREFIX.length) : metric);
const BOARD_FIELD = { all: "searches", zero: "zero", partial: "partial", other: "other", otherzero: "otherZero", overflow: "overflow" } as const;

export function searchDemandReportOf(
  totals: Iterable<[string, number]>,
  { since = null, termsFrom = null, limit = 50 }: { since?: string | null; termsFrom?: string | null; limit?: number } = {},
): SearchDemandReport {
  const boards = new Map<SearchBoard, BoardDemand>(
    SEARCH_BOARDS.map((board) => [board, { board, searches: 0, zero: 0, zeroRate: null, partial: 0, other: 0, otherZero: 0, overflow: 0 }]),
  );
  const terms = new Map<string, { board: SearchBoard; term: string; n: number; p: number; z: number }>();
  for (const [stored, raw] of totals) {
    const n = Math.max(0, Number(raw) || 0);
    if (!n) continue;
    const metric = strip(stored);
    let m: RegExpExecArray | null;
    if ((m = BOARD_RE.exec(metric))) {
      boards.get(m[1] as SearchBoard)![BOARD_FIELD[m[2] as keyof typeof BOARD_FIELD]] += n;
    } else if ((m = TERM_RE.exec(metric)) && isVocabularyTerm(m[3])) {
      const key = `${m[1]}\u0000${m[3]}`;
      const t = terms.get(key) ?? { board: m[1] as SearchBoard, term: m[3], n: 0, p: 0, z: 0 };
      t[m[2] as "n" | "p" | "z"] += n;
      terms.set(key, t);
    }
  }
  for (const b of boards.values()) {
    b.zeroRate = b.searches ? b.zero / b.searches : null;
  }
  const all: TermDemand[] = [...terms.values()].map(({ board, term, n, p, z }) => {
    const zero = Math.min(z, n);
    return { board, term, searches: n + p, exact: n, zero, zeroRate: n ? zero / n : null };
  });
  const shown = all.filter((t) => t.searches >= MIN_TERM_COUNT);
  const byName = (a: TermDemand, b: TermDemand) => a.board.localeCompare(b.board) || a.term.localeCompare(b.term);
  return {
    since,
    termsFrom,
    boards: [...boards.values()],
    terms: [...shown].sort((a, b) => b.searches - a.searches || byName(a, b)).slice(0, limit),
    unmet: shown
      .filter((t) => t.zero >= MIN_TERM_COUNT)
      .sort((a, b) => b.zero - a.zero || (b.zeroRate ?? 0) - (a.zeroRate ?? 0) || byName(a, b))
      .slice(0, limit),
    hidden: all.length - shown.length,
  };
}

const dateOf = (day: string) => new Date(`${day}T00:00:00Z`);
const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const addDays = (day: string, n: number) => dayOf(new Date(dateOf(day).getTime() + n * 86_400_000));

// `from` inclusive, `until` exclusive (KST days); `today` for the retention
// cut-off (term totals before it are already deleted or about to be).
// `limit` caps terms/unmet (default 50, the admin table); the S-4 digest asks
// for every unmet term so found-board words are never pushed out by lost ones.
export async function loadSearchDemand(from: string, until: string, today: string, { limit }: { limit?: number } = {}): Promise<SearchDemandReport> {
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
    return searchDemandReportOf(totals, { since, termsFrom: termsFrom < until ? termsFrom : null, limit });
  } catch {
    return searchDemandReportOf([]);
  }
}
