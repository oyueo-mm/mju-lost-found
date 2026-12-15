import { ZERO_RESULT_PREFIX, type ZeroResultEvent } from "./zeroResultCodes";

// 관리자 대시보드 > 검색: what people did on a 0건 search screen (S-1).
// Counts only (fixed event names, ./zeroResultCodes.ts). `since`: the
// first day any of these counters was ever written in this environment --
// before it the counters did not exist (or nobody pressed yet), so a period
// before it is 기록 없음, never 0.

export type ZeroResultReport = {
  since: string | null;
  alert: number;
  lostPost: number;
  alertCreated: number;
};

export type ZeroResultRow = { metric: string; value: number };

export function zeroResultReportOf(rows: ZeroResultRow[], since: string | null): ZeroResultReport {
  const total = (event: ZeroResultEvent) =>
    rows.reduce((sum, r) => (r.metric === `${ZERO_RESULT_PREFIX}${event}` ? sum + r.value : sum), 0);
  return { since, alert: total("alert"), lostPost: total("lost_post"), alertCreated: total("alert_created") };
}
