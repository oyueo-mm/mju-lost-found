// Preview 가상 통계: the six scenarios and the fixed, past date window each one
// owns. Real usage cannot fall in these windows (they end before the
// service's first real day), so synthetic counters and real counters never
// share a MetricDaily row; a scenario is removed by deleting its own window.
// Pure data, safe to import from pages and scripts.

export const SYNTHETIC_SCENARIOS = ["normal", "low_sample", "spike", "long_trend", "missing", "error"] as const;
export type SyntheticScenario = (typeof SYNTHETIC_SCENARIOS)[number];

export const isSyntheticScenario = (v: unknown): v is SyntheticScenario => typeof v === "string" && (SYNTHETIC_SCENARIOS as readonly string[]).includes(v);

type Spec = { label: string; description: string; from: string; days: number; seed: number };

export const SYNTHETIC_SPECS: Record<SyntheticScenario, Spec> = {
  long_trend: { label: "장기 추세", description: "270일, 완만한 성장과 학기 주기(개강·방학)", from: "2024-02-01", days: 270, seed: 20240201 },
  normal: { label: "정상", description: "평일·주말 리듬이 있는 59일, 모든 지표가 채워진 상태", from: "2025-03-03", days: 59, seed: 20250303 },
  low_sample: { label: "저표본", description: "하루 방문 몇 건 수준. 비율은 '표본 부족'으로 보여야 함", from: "2025-05-05", days: 30, seed: 20250505 },
  spike: { label: "급증", description: "45일 중 3일 동안 평소의 약 6배(홍보 직후)", from: "2025-06-16", days: 45, seed: 20250616 },
  missing: { label: "결측", description: "일부 지표 계열이 아예 없고 5일은 기록이 없음('미측정'으로 보여야 함)", from: "2025-09-01", days: 44, seed: 20250901 },
  error: { label: "오류", description: "합계가 맞지 않거나 단계가 거꾸로인 비정상 값(화면이 깨지지 않아야 함)", from: "2025-11-03", days: 28, seed: 20251103 },
};

export function addDaysIso(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function windowOf(s: SyntheticScenario): { from: string; to: string; days: string[] } {
  const spec = SYNTHETIC_SPECS[s];
  const days = Array.from({ length: spec.days }, (_, i) => addDaysIso(spec.from, i));
  return { from: spec.from, to: days[days.length - 1], days };
}

/** The scenario whose window contains `day`, if any. */
export function scenarioOfDay(day: string): SyntheticScenario | null {
  return SYNTHETIC_SCENARIOS.find((s) => {
    const w = windowOf(s);
    return day >= w.from && day <= w.to;
  }) ?? null;
}

/** Scenarios whose window overlaps [from, to]. */
export function scenariosInRange(from: string, to: string): SyntheticScenario[] {
  return SYNTHETIC_SCENARIOS.filter((s) => {
    const w = windowOf(s);
    return w.from <= to && w.to >= from;
  });
}

/** True when [from, until) (until exclusive) lies wholly inside one scenario window. */
export function insideOneWindow(from: string, until: string): boolean {
  const last = addDaysIso(until, -1);
  return SYNTHETIC_SCENARIOS.some((s) => {
    const w = windowOf(s);
    return from >= w.from && last <= w.to;
  });
}
