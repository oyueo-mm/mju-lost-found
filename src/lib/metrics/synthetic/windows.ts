// 가상 통계: the six scenarios a Preview administrator can look at. Nothing is
// stored: the numbers are drawn on demand (generate.ts), relative to today,
// for whatever period the dashboard asks for. Pure data, safe to import
// anywhere.

export const SYNTHETIC_SCENARIOS = ["normal", "low_sample", "spike", "long_trend", "missing", "error"] as const;
export type SyntheticScenario = (typeof SYNTHETIC_SCENARIOS)[number];

export const isSyntheticScenario = (v: unknown): v is SyntheticScenario => typeof v === "string" && (SYNTHETIC_SCENARIOS as readonly string[]).includes(v);

/** Days of data before today (older days are 미측정). */
export const SYNTHETIC_SPAN_DAYS = 270;

export const SYNTHETIC_SPECS: Record<SyntheticScenario, { label: string; description: string }> = {
  normal: { label: "정상", description: "평일·주말 리듬이 있고 모든 지표가 채워진 상태" },
  low_sample: { label: "저표본", description: "하루 방문 몇 건 수준. 비율은 '표본 부족'으로 보여야 함" },
  spike: { label: "급증", description: "최근 10~12일 전 사흘 동안 평소의 약 6배(홍보 직후)" },
  long_trend: { label: "장기 추세", description: "270일에 걸친 완만한 성장과 학기 주기(개강·방학)" },
  missing: { label: "결측", description: "일부 지표 계열이 없고 5~9일 전은 기록이 없음('미측정'으로 보여야 함)" },
  error: { label: "오류", description: "합계가 맞지 않거나 단계가 거꾸로인 비정상 값(화면이 깨지지 않아야 함)" },
};

export function addDaysIso(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// PR #143 (first version) wrote synthetic counters INTO the Preview database,
// in past windows between 2024-02 and 2025-11. That design is gone; this range
// remains only so the leftovers can be found and removed (legacy.ts). The
// repository's first commit is 2026-09-04 and collection began 2026-10-13, so
// no real counter can exist in 2024-2025.
export const LEGACY_RANGE = { from: "2024-01-01", to: "2025-12-31" } as const;
