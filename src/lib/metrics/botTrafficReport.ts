import { BOT_CLASSES, BOT_TRAFFIC_PREFIX, isBotClass, type BotClass } from "./botTraffic";

// 관리자 대시보드 > 서버 상태: 공개 페이지 서버 요청의 분류별 합계(C-3).
// `since`: 이 환경에서 이 합계가 처음 기록된 날. 그 전 기간은 0이 아니라 기록 없음.
export type BotTrafficReport = {
  since: string | null;
  counts: Record<BotClass, number>;
  total: number;
  bots: number; // human 제외 전체
};

export type BotTrafficRow = { metric: string; value: number };

export function botTrafficReportOf(rows: BotTrafficRow[], since: string | null): BotTrafficReport {
  const counts = Object.fromEntries(BOT_CLASSES.map((c) => [c, 0])) as Record<BotClass, number>;
  for (const row of rows) {
    if (!row.metric.startsWith(BOT_TRAFFIC_PREFIX)) continue;
    const cls = row.metric.slice(BOT_TRAFFIC_PREFIX.length);
    if (isBotClass(cls)) counts[cls] += row.value;
  }
  const total = BOT_CLASSES.reduce((sum, c) => sum + counts[c], 0);
  return { since, counts, total, bots: total - counts.human };
}
