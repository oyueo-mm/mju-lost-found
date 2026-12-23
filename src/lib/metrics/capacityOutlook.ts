// 단계 4 C-5: Supabase 저장 용량 추이. 매일 새벽 기록하는 용량(capacity.*_mb)의
// 최근 30일 변화로 하루 증가량과 "이 속도면 유료 전환 검토 기준(70%)까지 며칠"을
// 계산한다. 새로 모으는 값은 없다(이미 매일 기록하는 두 숫자만 쓴다).
// 기준: docs/operations.md 13장(Supabase Free 한도 70%에서 유료 전환 검토).
export const CAPACITY_TREND_DAYS = 30;
export const CAPACITY_MIN_SPAN_DAYS = 7; // a shorter span is too noisy for a rate
export const CAPACITY_WATCH_RATIO = 0.6;
export const CAPACITY_PLAN_RATIO = 0.7;
export const CAPACITY_SOON_DAYS = 60;

export type CapacitySnapshot = { day: string; dbMb: number; storageMb: number };
export type ResourceOutlook = {
  usedMb: number;
  limitMb: number;
  ratio: number;
  spanDays: number | null; // null: no earlier snapshot far enough back
  growthMb: number | null; // over spanDays
  perDayMb: number | null;
  daysToPlan: number | null; // null: already there, not growing, or no rate
  level: "ok" | "watch" | "plan" | "soon";
};

const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`);

export function resourceOutlook(usedMb: number, limitMb: number, base: { day: string; mb: number } | null, day: string): ResourceOutlook {
  const ratio = usedMb / limitMb;
  const span = base ? Math.round((dayMs(day) - dayMs(base.day)) / 86_400_000) : 0;
  const measured = base !== null && span >= CAPACITY_MIN_SPAN_DAYS;
  const growthMb = measured ? usedMb - base.mb : null;
  const perDayMb = growthMb !== null ? growthMb / span : null;
  const planMb = limitMb * CAPACITY_PLAN_RATIO;
  const daysToPlan = ratio < CAPACITY_PLAN_RATIO && perDayMb !== null && perDayMb > 0 ? Math.ceil((planMb - usedMb) / perDayMb) : null;
  const level = ratio >= CAPACITY_PLAN_RATIO ? "plan" : daysToPlan !== null && daysToPlan <= CAPACITY_SOON_DAYS ? "soon" : ratio >= CAPACITY_WATCH_RATIO ? "watch" : "ok";
  return { usedMb, limitMb, ratio, spanDays: measured ? span : null, growthMb, perDayMb, daysToPlan, level };
}

// latest: the newest snapshot; base: the oldest one kept within CAPACITY_TREND_DAYS before it.
export function capacityOutlook(latest: CapacitySnapshot, base: CapacitySnapshot | null, limits: { db: number; storage: number }) {
  return {
    db: resourceOutlook(latest.dbMb, limits.db, base ? { day: base.day, mb: base.dbMb } : null, latest.day),
    storage: resourceOutlook(latest.storageMb, limits.storage, base ? { day: base.day, mb: base.storageMb } : null, latest.day),
  };
}

// One line under a meter. Numbers only, rounded for reading.
export function outlookLine(o: ResourceOutlook): string {
  if (o.spanDays === null || o.growthMb === null || o.perDayMb === null) return `추이: 기록이 ${CAPACITY_MIN_SPAN_DAYS}일 이상 쌓이면 계산합니다.`;
  const growth = `최근 ${o.spanDays}일 ${o.growthMb >= 0 ? "+" : ""}${o.growthMb.toFixed(1)}MB(하루 ${o.perDayMb.toFixed(2)}MB)`;
  if (o.level === "plan") return `${growth} · 유료 전환 검토 기준(70%)에 닿았습니다.`;
  if (o.daysToPlan === null) return `${growth} · 늘지 않고 있어 70% 도달 예상 없음.`;
  return `${growth} · 이 속도면 70%까지 약 ${o.daysToPlan.toLocaleString("ko-KR")}일.`;
}
