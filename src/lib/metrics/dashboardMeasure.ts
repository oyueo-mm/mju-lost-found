// 운영 통계 대시보드: how a number is allowed to be read. Pure helpers shared by
// every area of /admin/stats, so 0건 / 미측정 / 표본 부족 / 비교 불가 are decided
// in one place and never drawn as if they were the same thing.
//
// - A rate needs a base: below MIN_RATE_SAMPLE the counts are still shown,
//   but the percentage is "표본 부족" and is never highlighted (3 visits that
//   all left are not "100% 이탈").
// - A period comparison needs both periods measured in full; with a small
//   previous value the difference is given in counts, not in percent.

export const MIN_RATE_SAMPLE = 20;
export const MIN_PERCENT_BASE = 10;

export type Rate =
  | { kind: "unmeasured" } // the count had not begun
  | { kind: "empty" } // measured, but nothing to divide by (0건)
  | { kind: "small"; n: number; d: number } // too few to read as a rate
  | { kind: "rate"; value: number; n: number; d: number };

export function rateOf(n: number | null, d: number | null, min = MIN_RATE_SAMPLE): Rate {
  if (n === null || d === null) return { kind: "unmeasured" };
  if (d <= 0) return { kind: "empty" };
  if (d < min) return { kind: "small", n, d };
  return { kind: "rate", value: n / d, n, d };
}

export const percent = (value: number, digits = 0) => `${(value * 100).toFixed(digits)}%`;

export function rateText(rate: Rate, digits = 0): string {
  switch (rate.kind) {
    case "unmeasured":
      return "미측정";
    case "empty":
      return "-";
    case "small":
      return "표본 부족";
    case "rate":
      return percent(rate.value, digits);
  }
}

export type Delta =
  | { kind: "unmeasured" } // either period not measured in full
  | { kind: "new"; diff: number } // nothing before, something now
  | { kind: "same" }
  | { kind: "count"; diff: number } // previous too small for a percentage
  | { kind: "percent"; diff: number; ratio: number };

export function deltaOf(current: number | null, previous: number | null, { comparable = true, minBase = MIN_PERCENT_BASE } = {}): Delta {
  if (!comparable || current === null || previous === null) return { kind: "unmeasured" };
  const diff = current - previous;
  if (diff === 0) return { kind: "same" };
  if (previous === 0) return { kind: "new", diff };
  if (previous < minBase) return { kind: "count", diff };
  return { kind: "percent", diff, ratio: diff / previous };
}

const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toLocaleString("ko-KR")}`;

export function deltaText(delta: Delta, unit = ""): string {
  switch (delta.kind) {
    case "unmeasured":
      return "비교 불가";
    case "same":
      return "변화 없음";
    case "new":
    case "count":
      return `${signed(delta.diff)}${unit}`;
    case "percent":
      return `${delta.ratio > 0 ? "+" : "−"}${Math.abs(Math.round(delta.ratio * 100))}%`;
  }
}

const DAY_MS = 86_400_000;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const msOf = (day: string) => Date.parse(`${day}T00:00:00Z`);

// The period of the same length right before [from, until).
export function previousPeriod(from: string, until: string): { from: string; until: string; days: number } {
  const days = Math.round((msOf(until) - msOf(from)) / DAY_MS);
  return { from: dayOf(msOf(from) - days * DAY_MS), until: from, days };
}

// Is the current period still running (it ends after today)? Its last day is
// then only partly counted, which a comparison has to say.
export const runsToday = (until: string, today: string) => until > today;

export type Spike = { index: number; value: number; base: number; ratio: number };

// 급증: the one bucket that stands far above the rest. It needs enough
// measured buckets to know "usual" (median of the others, never a guess from
// one or two), a floor on the size (a jump from 2 to 9 visits is noise),
// and at least SPIKE_RATIO times the usual. Unmeasured buckets (null) are
// not zeros: they are left out.
export const SPIKE_RATIO = 3;
export const SPIKE_MIN_VALUE = 30;
export const SPIKE_MIN_BUCKETS = 5;

export function findSpike(series: (number | null)[]): Spike | null {
  const measured = series.map((v, index) => ({ v, index })).filter((x): x is { v: number; index: number } => x.v !== null);
  if (measured.length < SPIKE_MIN_BUCKETS) return null;
  const peak = measured.reduce((a, b) => (b.v > a.v ? b : a));
  const others = measured.filter((x) => x.index !== peak.index).map((x) => x.v).sort((a, b) => a - b);
  const mid = Math.floor(others.length / 2);
  const base = others.length % 2 ? others[mid] : (others[mid - 1] + others[mid]) / 2;
  if (peak.v < SPIKE_MIN_VALUE || peak.v < SPIKE_RATIO * Math.max(base, 1)) return null;
  return { index: peak.index, value: peak.v, base, ratio: peak.v / Math.max(base, 1) };
}
