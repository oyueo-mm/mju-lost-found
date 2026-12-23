// R-4 장기 보관 목록: 담당 기관이 접수한 뒤 오래 보관 중인 습득물을 모아 보여
// 주고, 경찰 제출(이관) 검토를 안내한다. 기준 일수는 운영 판단값이라 고정
// 선택지로만 받는다(결정 기록: docs/operations/long-term-custody.md).
//
// 보관 시작 시점은 기관 접수 확인(custody.confirmedAt)이고, 접수 기록이 없는
// 옛 글만 등록일(created_at)로 대신한다. 날짜 계산은 KST 자정 기준이다.

export const LONG_TERM_CUSTODY_DAY_OPTIONS = [7, 14, 30, 60] as const;
export type LongTermCustodyDays = (typeof LONG_TERM_CUSTODY_DAY_OPTIONS)[number];
export const LONG_TERM_CUSTODY_DEFAULT_DAYS: LongTermCustodyDays = 14;

const DAY_MS = 86_400_000;
const KST_OFFSET_MS = 9 * 3_600_000;

export function parseLongTermDays(raw: string | undefined): LongTermCustodyDays {
  const n = Number(raw);
  return (LONG_TERM_CUSTODY_DAY_OPTIONS as readonly number[]).includes(n) ? (n as LongTermCustodyDays) : LONG_TERM_CUSTODY_DEFAULT_DAYS;
}

function kstDayNumber(at: Date): number {
  return Math.floor((at.getTime() + KST_OFFSET_MS) / DAY_MS);
}

// "보관 시작"으로 쓸 시점: 형식이 맞는 접수 확인 시각, 없으면 등록일.
export function custodyStartedAt(confirmedAt: string | null | undefined, createdAt: Date): Date {
  if (confirmedAt && /^\d{4}-\d{2}-\d{2}T/.test(confirmedAt)) {
    const at = new Date(confirmedAt);
    if (!Number.isNaN(at.getTime())) return at;
  }
  return createdAt;
}

// 보관 시작일을 0일째로 센 KST 날짜 차이. 시작이 미래(시계 차이)면 0.
export function custodyDaysElapsed(startedAt: Date, now: Date = new Date()): number {
  return Math.max(0, kstDayNumber(now) - kstDayNumber(startedAt));
}

// 이 시각 이전에 보관을 시작한 물품이 "N일 이상 보관"이다(KST 자정 경계).
// custodyDaysElapsed(start, now) >= days  <=>  start < longTermCutoff(days, now)
export function longTermCutoff(days: number, now: Date = new Date()): Date {
  const startOfTodayKst = kstDayNumber(now) * DAY_MS - KST_OFFSET_MS;
  return new Date(startOfTodayKst - (days - 1) * DAY_MS);
}
