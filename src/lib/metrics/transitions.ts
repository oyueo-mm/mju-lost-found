import { isPageKind, PAGE_KINDS, type PageKind } from "./visits";

// 화면 이동 (운영 통계): how visitors move between screens, as anonymous
// daily totals only -- "this many views went from screen kind A to screen
// kind B on this KST day". No person's path, session list, URL, post id or
// query is collected or stored; a total is one of at most 16 x 16 fixed
// names (MetricDaily, the same batched write as the other visit counters).
//
// What one step is: a page view that continues a visit session in the same
// tab, counted under the tab's previous screen kind (components/layout/
// VisitBeacon keeps that kind in the tab's sessionStorage). A session's
// first view is an entry (visit.start.page.<kind>), and where a session
// ended is 방문 시간·이탈's end screen (visit.flow.exit.<kind>.<device>).
// Together they give, for each screen: how visitors arrived (entry or from
// which screen), where they went next, and how often the visit ended there.
//
// Limits, kept honest rather than guessed: a link opened in a new tab
// starts that tab without a previous screen (no step); a view that a
// remount reports twice within 2 s is one view; admins and opted-out
// browsers are left out like every visit counter. Steps begin with the
// release that carries this code -- earlier days have none (coverage).

// MetricDaily names (written through addDailyCount, which files "visit.*"
// under the audience_v3 namespace; read back through that prefix).
export const STEP_PREFIX = "visit.step.";
export const STORED_PREFIX = "audience_v3.";

export type StepCount = { from: PageKind; to: PageKind; count: number };
export type ScreenFlow = {
  kind: PageKind;
  entries: number; // sessions that started on this screen
  inbound: number; // steps into this screen from another view in the same tab
  outbound: number; // steps from this screen to the next one
  exits: number; // sessions whose last screen (so far) is this one
  exitRate: number | null; // exits / (outbound + exits)
  next: { to: PageKind; count: number; share: number }[]; // share of (outbound + exits)
};
export type TransitionReport = {
  since: string | null; // first day with steps (null: not measured yet)
  steps: number;
  pairs: StepCount[]; // most frequent first
  screens: ScreenFlow[]; // most used first (entries + inbound)
};

const kinds = new Set<string>(PAGE_KINDS);
const STEP_RE = /^visit\.step\.([a-z_]+)\.([a-z_]+)$/;
const START_RE = /^visit\.start\.page\.([a-z_]+)$/;
const EXIT_RE = /^visit\.flow\.exit\.([a-z_]+)\.[a-z]+$/;

export const stripStored = (metric: string) => (metric.startsWith(STORED_PREFIX) ? metric.slice(STORED_PREFIX.length) : metric);

// From summed counters (metric name -> total over the range; stored or plain
// names). Negative totals (flow buckets mid-move) count as 0. Unknown names
// are ignored.
export function transitionReportOf(totals: Iterable<[string, number]>, since: string | null, topNext = 5): TransitionReport {
  const pairs = new Map<string, StepCount>();
  const entries = new Map<PageKind, number>();
  const exits = new Map<PageKind, number>();
  const add = (map: Map<PageKind, number>, kind: PageKind, n: number) => map.set(kind, (map.get(kind) ?? 0) + n);
  for (const [stored, raw] of totals) {
    const n = Math.max(0, Number(raw) || 0);
    if (!n) continue;
    const metric = stripStored(stored);
    let m: RegExpExecArray | null;
    if ((m = STEP_RE.exec(metric)) && kinds.has(m[1]) && kinds.has(m[2])) {
      const key = `${m[1]}>${m[2]}`;
      const pair = pairs.get(key) ?? { from: m[1] as PageKind, to: m[2] as PageKind, count: 0 };
      pair.count += n;
      pairs.set(key, pair);
    } else if ((m = START_RE.exec(metric)) && isPageKind(m[1])) add(entries, m[1], n);
    else if ((m = EXIT_RE.exec(metric)) && isPageKind(m[1])) add(exits, m[1], n);
  }
  const sorted = [...pairs.values()].sort((a, b) => b.count - a.count || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  const screens: ScreenFlow[] = PAGE_KINDS.filter((k) => k !== "admin").map((kind) => {
    const out = sorted.filter((p) => p.from === kind);
    const outbound = out.reduce((s, p) => s + p.count, 0);
    const inbound = sorted.filter((p) => p.to === kind).reduce((s, p) => s + p.count, 0);
    const ended = exits.get(kind) ?? 0;
    const base = outbound + ended;
    return {
      kind,
      entries: entries.get(kind) ?? 0,
      inbound,
      outbound,
      exits: ended,
      exitRate: base ? ended / base : null,
      next: out.slice(0, topNext).map((p) => ({ to: p.to, count: p.count, share: p.count / base })),
    };
  });
  screens.sort((a, b) => b.entries + b.inbound - (a.entries + a.inbound) || PAGE_KINDS.indexOf(a.kind) - PAGE_KINDS.indexOf(b.kind));
  return { since, steps: sorted.reduce((s, p) => s + p.count, 0), pairs: sorted, screens: screens.filter((s) => s.entries + s.inbound + s.outbound + s.exits > 0) };
}
